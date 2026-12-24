import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LogSink, auditLog } from "./audit.js";
import { sha256Hex } from "./crypto.js";
import { logoIcons } from "./logo.js";
import {
  EMAIL_COLLECTION,
  GoogleApiError,
  type CreateFormInput,
  UTF8_BOM,
  createGoogleForm,
  editGoogleForm,
  formatResponsesReadable,
  getGoogleForm,
  listAllGoogleFormResponses,
  listGoogleFormResponses,
  questionLabels,
  responsesToCsv,
  setFormPublishSettings,
} from "./formsClient.js";
import { QUESTION_TYPES, VALIDATION_TYPES } from "./questions.js";
import type { LinkShortener } from "./shortLinks.js";
import { summarizeResponses } from "./summary.js";
import { TEMPLATE_NAMES, templateToForm } from "./templates.js";
import { verifyFormLink } from "./verifyLink.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

const whole = (min: number, max: number) => z.number().int().min(min).max(max);
const filled = () => z.string().min(1);
const someOf = <T extends z.ZodType>(item: T) => z.array(item).min(1);

const OWNER_STEP_NOTE =
  "Google's API cannot set validation, confirmationMessage or limitOneResponse. When you use them, the result has an ownerStep with a script: show the user its instructions and script, and say those settings are not active until they run it.";

const ValidationSchema = z
  .object({
    type: z
      .enum(VALIDATION_TYPES)
      .describe(
        "The rule. number_range uses min and/or max. min_length and max_length use length. regex uses the regex field. email and url need nothing else"
      ),
    min: z.number().optional().describe("number_range: lowest allowed number"),
    max: z.number().optional().describe("number_range: highest allowed number"),
    length: whole(1, 100_000).optional().describe("min_length or max_length: number of characters"),
    regex: filled().optional().describe("regex: expression the whole answer must match (RE2 syntax)"),
    errorText: z.string().optional().describe("Message shown when an answer breaks the rule"),
  })
  .describe(
    "One answer rule for a short_text or paragraph question. Not active until the owner runs the returned script"
  );

const QuestionSchema = z.object({
  title: filled().describe("Question prompt shown to respondents"),
  description: z.string().optional().describe("Optional helper text"),
  type: z
    .enum(QUESTION_TYPES)
    .describe(
      "Input type: short_text (one line), paragraph (long text), multiple_choice (pick one), checkbox (pick several), dropdown (pick one from a menu), scale (a number), date, time"
    ),
  required: z.boolean().optional().default(false).describe("Whether respondents must answer"),
  options: z
    .array(filled())
    .optional()
    .describe("Answer choices. Required for multiple_choice, checkbox and dropdown"),
  scaleLow: whole(0, 1).optional().describe("Scale start: 0 or 1 (default 1)"),
  scaleHigh: whole(2, 10).optional().describe("Scale end: 2 to 10 (default 5)"),
  scaleLowLabel: z.string().optional().describe("Label for the low end of the scale"),
  scaleHighLabel: z.string().optional().describe("Label for the high end of the scale"),
  includeYear: z.boolean().optional().describe("Date questions: ask for the year (default true)"),
  includeTime: z.boolean().optional().describe("Date questions: also ask for a time (default false)"),
  validation: ValidationSchema.optional(),
  points: whole(0, 10_000)
    .optional()
    .describe("Quiz: points for a correct answer (default 1 when correctAnswers is given)"),
  correctAnswers: z
    .array(filled())
    .optional()
    .describe("Quiz: correct answers for choice or short_text questions. Choices must match options exactly"),
  feedbackCorrect: z
    .string()
    .optional()
    .describe("Quiz: shown after a correct answer. Choice questions with correctAnswers only"),
  feedbackIncorrect: z
    .string()
    .optional()
    .describe("Quiz: shown after a wrong answer. Choice questions with correctAnswers only"),
  feedbackGeneral: z.string().optional().describe("Quiz: shown whatever the answer"),
});

const settingsSchema = {
  isQuiz: z
    .boolean()
    .optional()
    .describe("Quiz mode. Turned on automatically when a question has points or correct answers"),
  emailCollection: z
    .enum(Object.keys(EMAIL_COLLECTION) as [keyof typeof EMAIL_COLLECTION])
    .optional()
    .describe(
      "Collect email addresses: none, verified (respondents must sign in to Google), or responder_input (they type an address and Google checks its format). Prefer this to an email question"
    ),
  confirmationMessage: filled()
    .optional()
    .describe("Message shown after submitting. Not active until the owner runs the returned script"),
  limitOneResponse: z
    .boolean()
    .optional()
    .describe(
      "Allow one response per person, who must then sign in to Google. Not active until the owner runs the returned script"
    ),
};

const formIdSchema = filled()
  .describe("Form ID: the part between /d/ and /edit in the form's edit URL. Not the /d/e/... public ID");

const customSlugSchema = z
  .string()
  .optional()
  .describe("Your own ending for the short link, /f/<slug>: 3 to 40 letters, digits, hyphens or underscores");

const shortLinkSchema = {
  createShortLink: z
    .boolean()
    .optional()
    .default(true)
    .describe("Also return shortUrl, a short link to the form"),
  customSlug: customSlugSchema,
};

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const CREATES = { ...READ_ONLY, readOnlyHint: false, idempotentHint: false };

/**
 * Apps sometimes send the same creation twice, for example after asking the user
 * to confirm. A repeat within this window gets the first form, not a second one.
 * This is kept per instance, so it is a safeguard and not a guarantee.
 */
const REPEAT_WINDOW_MS = 120_000;
type CreatedForm = Awaited<ReturnType<typeof createGoogleForm>> & {
  shortUrl?: string;
  shortUrlNote?: string;
};
const recentForms = new Map<string, Promise<CreatedForm>>();

async function createFormOnce(userId: string, args: unknown, create: () => Promise<CreatedForm>) {
  const key = sha256Hex(JSON.stringify([userId, args]));
  const earlier = recentForms.get(key);
  if (earlier) {
    return {
      ...(await earlier),
      note: "This identical form was created moments ago, so no second copy was made. For a separate copy, use a different documentTitle.",
    };
  }
  const creation = create();
  recentForms.set(key, creation);
  try {
    const form = await creation;
    setTimeout(() => recentForms.delete(key), REPEAT_WINDOW_MS).unref();
    return form;
  } catch (error) {
    recentForms.delete(key);
    throw error;
  }
}

/** Creates the form, then its short link. A form is never lost because its short link failed. */
async function createWithShortLink(
  accessToken: string,
  form: CreateFormInput,
  options: { createShortLink?: boolean; customSlug?: string },
  shortener?: LinkShortener
): Promise<CreatedForm> {
  const wanted = options.createShortLink !== false;
  if (wanted && options.customSlug !== undefined) {
    if (!shortener) throw new Error("customSlug needs the remote (HTTP) server.");
    await shortener.checkSlug(options.customSlug);
  }
  const created = await createGoogleForm(accessToken, form);
  if (!wanted || !shortener?.available) return created;
  try {
    const link = await shortener.shorten(created.responderUri, options.customSlug, created.formId);
    return { ...created, shortUrl: link.shortUrl, ...(link.note ? { shortUrlNote: link.note } : {}) };
  } catch {
    return {
      ...created,
      shortUrlNote: "The form was created, but its short link was not. Share responderUri, or try shorten_form_link.",
    };
  }
}

export interface ServerContext {
  userId: string;
  logSink?: LogSink;
  /** Set when hosted, so clients can load the logo by URL. */
  publicBaseUrl?: string;
  shortener?: LinkShortener;
}

export function buildGoogleFormsMcpServer(accessToken: string, context: ServerContext) {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
    icons: logoIcons(context.publicBaseUrl),
  });

  /** Runs a tool and writes one audit line, whether it succeeds or fails. */
  async function audited(tool: string, run: () => Promise<string>) {
    const startedAt = performance.now();
    const record = (status: "ok" | "error", errorCode?: string) =>
      auditLog(
        {
          tool,
          userId: context.userId,
          status,
          latencyMs: performance.now() - startedAt,
          errorCode,
        },
        context.logSink
      );
    try {
      const text = await run();
      record("ok");
      return { content: [{ type: "text" as const, text }] };
    } catch (error) {
      record(
        "error",
        error instanceof GoogleApiError
          ? `google_${error.status}`
          : error instanceof Error
            ? error.name
            : "unknown"
      );
      throw error;
    }
  }

  const toJson = (value: unknown) => JSON.stringify(value, null, 2);

  server.registerTool(
    "create_google_form",
    {
      title: "Create Google Form",
      description: `Create a new Google Form with your own questions, publish it by default, and return its public link (responderUri), a short link to share (shortUrl) and the edit link (editUrl). Use create_form_from_template for a standard form, and update_google_form to change an existing one. ${OWNER_STEP_NOTE}`,
      inputSchema: {
        title: filled().describe("Form title shown to respondents"),
        documentTitle: z.string().optional().describe("File name in Google Drive (default: the title)"),
        description: z.string().optional().describe("Text under the title, such as a consent note"),
        ...settingsSchema,
        ...shortLinkSchema,
        publish: z
          .boolean()
          .optional()
          .default(true)
          .describe("Publish now so people can respond. false keeps it unpublished"),
        questions: someOf(QuestionSchema).describe("Questions, in order"),
      },
      annotations: CREATES,
    },
    async (args) =>
      audited("create_google_form", async () =>
        toJson(
          await createFormOnce(context.userId, args, () =>
            createWithShortLink(accessToken, args, args, context.shortener)
          )
        )
      )
  );

  server.registerTool(
    "create_form_from_template",
    {
      title: "Create Form from Template",
      description:
        "Create and publish a ready-made Google Form in English or Arabic. Templates: beta_testers (recruit app testers), event_rsvp (attendance), feedback_survey (satisfaction and suggestions), intake_form (client or service requests). Returns the same links as create_google_form. Use create_google_form when the user lists their own questions.",
      inputSchema: {
        template: z.enum(TEMPLATE_NAMES).describe("Which template to use"),
        language: z.enum(["en", "ar"]).optional().default("en").describe("en for English, ar for Arabic"),
        subject: filled()
          .describe("Name of the app, event, product or organisation, used in the title and text"),
        title: filled().optional().describe("Replaces the template's title"),
        description: filled().optional().describe("Replaces the template's description"),
        ...shortLinkSchema,
        publish: z.boolean().optional().default(true).describe("Publish now so people can respond"),
      },
      annotations: CREATES,
    },
    async (args) =>
      audited("create_form_from_template", async () =>
        toJson(
          await createFormOnce(context.userId, args, () =>
            createWithShortLink(accessToken, templateToForm(args), args, context.shortener)
          )
        )
      )
  );

  server.registerTool(
    "get_google_form",
    {
      title: "Get Google Form",
      description:
        "Read an existing form's title, settings, questions, item IDs and links. Does not return responses.",
      inputSchema: { formId: formIdSchema },
      annotations: READ_ONLY,
    },
    async ({ formId }) =>
      audited("get_google_form", async () => toJson(await getGoogleForm(accessToken, formId)))
  );

  server.registerTool(
    "set_form_publish_settings",
    {
      title: "Set Form Publish Settings",
      description:
        "Publish or unpublish a form, or open or close it to new responses. To close a form but keep its page visible, use isPublished true with isAcceptingResponses false.",
      inputSchema: {
        formId: formIdSchema,
        isPublished: z.boolean().describe("Whether the form is visible to respondents"),
        isAcceptingResponses: z
          .boolean()
          .describe("Whether people can submit answers. Must be false when isPublished is false"),
      },
      annotations: { ...CREATES, idempotentHint: true },
    },
    async ({ formId, isPublished, isAcceptingResponses }) =>
      audited("set_form_publish_settings", async () =>
        toJson(await setFormPublishSettings(accessToken, formId, isPublished, isAcceptingResponses))
      )
  );

  server.registerTool(
    "update_google_form",
    {
      title: "Update Google Form",
      description: `Change an existing form. Use addQuestions to add questions at the end, and the settings fields for quiz mode, email collection, confirmation message or one response per person. Use requests only for other edits, such as changing, moving or deleting items; get the item positions from get_google_form first. ${OWNER_STEP_NOTE}`,
      inputSchema: {
        formId: formIdSchema,
        addQuestions: someOf(QuestionSchema).optional().describe("New questions to add at the end"),
        validations: someOf(
          z.object({
            questionTitle: filled().describe("Exact title of the existing question"),
            validation: ValidationSchema,
          })
        )
          .optional()
          .describe("Answer rules for existing short_text or paragraph questions"),
        ...settingsSchema,
        requests: someOf(z.record(z.string(), z.unknown()))
          .optional()
          .describe(
            "Advanced: raw Forms API v1 batchUpdate requests (createItem, updateItem, moveItem, deleteItem, updateFormInfo, updateSettings), applied first"
          ),
      },
      annotations: { ...CREATES, destructiveHint: true },
    },
    async ({ formId, ...input }) =>
      audited("update_google_form", async () =>
        toJson(await editGoogleForm(accessToken, formId, input))
      )
  );

  server.registerTool(
    "list_form_responses",
    {
      title: "List Form Responses",
      description:
        "Read individual responses, one page at a time, with each answer under its question title. Use summarize_responses for totals and percentages, and export_responses_csv for a spreadsheet.",
      inputSchema: {
        formId: formIdSchema,
        pageSize: whole(1, 100).optional().default(50).describe("Responses per page, 1 to 100"),
        pageToken: z
          .string()
          .optional()
          .describe("nextPageToken from the previous call, to get the next page"),
      },
      annotations: READ_ONLY,
    },
    async ({ formId, pageSize, pageToken }) =>
      audited("list_form_responses", async () => {
        const [form, page] = await Promise.all([
          getGoogleForm(accessToken, formId),
          listGoogleFormResponses(accessToken, formId, pageSize, pageToken),
        ]);
        const responses = formatResponsesReadable(form, page);
        return toJson({
          formId,
          count: responses.length,
          ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}),
          responses,
        });
      })
  );

  server.registerTool(
    "summarize_responses",
    {
      title: "Summarize Responses",
      description:
        "Get totals for all responses to a form: counts and percentages for multiple choice, checkbox, dropdown and scale questions, scale averages, and the written answers, all under their question titles. Best for questions such as 'what do people think?' or 'how many chose X?'.",
      inputSchema: {
        formId: formIdSchema,
        maxTextAnswers: whole(0, 500)
          .optional()
          .default(50)
          .describe("Most written answers to return for each question, 0 to 500. The rest are counted"),
      },
      annotations: READ_ONLY,
    },
    async ({ formId, maxTextAnswers }) =>
      audited("summarize_responses", async () => {
        const [form, all] = await Promise.all([
          getGoogleForm(accessToken, formId),
          listAllGoogleFormResponses(accessToken, formId),
        ]);
        return toJson({ formId, ...summarizeResponses(form, all, maxTextAnswers) });
      })
  );

  server.registerTool(
    "export_responses_csv",
    {
      title: "Export Responses as CSV",
      description:
        "Export every response as CSV text, one row per response and one column per question. Arabic and other languages open correctly in Excel by default. Save the text unchanged as a .csv file.",
      inputSchema: {
        formId: formIdSchema,
        includeBom: z
          .boolean()
          .optional()
          .default(true)
          .describe("Start with a UTF-8 byte order mark so Excel reads Arabic correctly. false for plain UTF-8"),
      },
      annotations: READ_ONLY,
    },
    async ({ formId, includeBom }) =>
      audited("export_responses_csv", async () => {
        const [form, all] = await Promise.all([
          getGoogleForm(accessToken, formId),
          listAllGoogleFormResponses(accessToken, formId),
        ]);
        const csv = responsesToCsv(formatResponsesReadable(form, all), questionLabels(form).values());
        return includeBom ? UTF8_BOM + csv : csv;
      })
  );

  server.registerTool(
    "shorten_form_link",
    {
      title: "Shorten Form Link",
      description:
        "Make a short link to an existing Google Form. New forms already come with a shortUrl, so use this for older forms or for a custom ending. Accepts only docs.google.com/forms and forms.gle links.",
      inputSchema: {
        url: filled().describe("Google Form URL to shorten. Use the public link, not the edit link"),
        customSlug: customSlugSchema,
      },
      annotations: CREATES,
    },
    async ({ url, customSlug }) =>
      audited("shorten_form_link", async () => {
        if (!context.shortener) throw new Error("Short links are not available on this server.");
        return toJson(await context.shortener.shorten(url, customSlug));
      })
  );

  server.registerTool(
    "verify_form_link",
    {
      title: "Verify Form Link",
      description:
        "Check a form link the way a signed-out visitor would see it: whether it opens, its title, and whether it accepts responses. Use it before sharing a link. When ok is false, problem says why.",
      inputSchema: {
        url: filled().describe("Google Form URL, forms.gle short link, or /f/<slug> link to verify"),
      },
      annotations: READ_ONLY,
    },
    async ({ url }) =>
      audited("verify_form_link", async () => toJson(await verifyFormLink(url, context.shortener)))
  );

  return server;
}
