import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LogSink, auditLog } from "./audit.js";
import { sha256Hex } from "./crypto.js";
import {
  copyFormFile,
  listForms,
  renameFormFile,
  setFormTrashed,
  shareForm,
  uploadFolderStep,
} from "./driveClient.js";
import { editFormItems } from "./editItems.js";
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
import { analyzeResponses, gradeQuiz } from "./insights.js";
import { QUESTION_TYPES, RATING_ICONS, VALIDATION_TYPES } from "./questions.js";
import { buildShareLinks } from "./shareLinks.js";
import type { LinkShortener } from "./shortLinks.js";
import { summarizeResponses } from "./summary.js";
import { TEMPLATE_LANGUAGES, TEMPLATE_NAMES, templateToForm } from "./templates.js";
import { verifyFormLink } from "./verifyLink.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

const whole = (min: number, max: number) => z.number().int().min(min).max(max);
const filled = () => z.string().min(1);
const someOf = <T extends z.ZodType>(item: T) => z.array(item).min(1);

const OWNER_STEP_NOTE =
  "Google's API cannot set some settings (their descriptions say so). When you use them, the result has an ownerStep with a script: show the user its instructions and script, and say those settings are not active until they run it.";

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
  title: filled().describe("Question, or the heading of a section, text, image or video"),
  description: z.string().optional().describe("Optional helper text"),
  type: z
    .enum(QUESTION_TYPES)
    .describe(
      "Input type: short_text (one line), paragraph (long text), multiple_choice (pick one), checkbox (pick several), dropdown (pick one from a menu), scale (a number), date, time (of day), duration (elapsed time), rating (icons), multiple_choice_grid and checkbox_grid (rows with shared options as columns). These collect no answer: section (starts a new page), text, image, video. File upload questions cannot be created here: Google allows them only in its own editor"
    ),
  required: z.boolean().optional().default(false).describe("Whether respondents must answer"),
  options: z
    .array(filled())
    .optional()
    .describe("Answer choices. Required for multiple_choice, checkbox, dropdown and grids"),
  rows: z.array(filled()).optional().describe("Grids: the rows, each answered separately"),
  addOther: z.boolean().optional().describe("multiple_choice, checkbox: add an Other choice with a text box"),
  shuffleOptions: z.boolean().optional().describe("Show the options (or grid rows) in random order"),
  imageUrl: z
    .string()
    .optional()
    .describe("Picture for the question, or for the image type. Public https address of a PNG, JPEG or GIF"),
  imageAlt: z.string().optional().describe("Describes the picture for people who cannot see it"),
  optionImageUrls: z
    .array(z.string())
    .optional()
    .describe("multiple_choice, checkbox: one picture address per option, in order. Empty string for none"),
  goTo: z
    .array(z.string())
    .optional()
    .describe(
      "multiple_choice, dropdown: where each option leads, in order: next, submit, restart, or the exact title of a section"
    ),
  videoUrl: z.string().optional().describe("video: YouTube link"),
  ratingIcon: z
    .enum(Object.keys(RATING_ICONS) as [keyof typeof RATING_ICONS])
    .optional()
    .describe("rating: icon to show (default star). scaleHigh sets how many, 3 to 10 (default 5)"),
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
  progressBar: z.boolean().optional().describe("Show a progress bar. Needs the script"),
  shuffleQuestions: z.boolean().optional().describe("Show questions in random order. Needs the script"),
  allowResponseEdits: z
    .boolean()
    .optional()
    .describe("Let people change their answers after submitting. Needs the script"),
  showRespondAgain: z.boolean().optional().describe("Show a link to submit another response. Needs the script"),
  showResultsSummary: z
    .boolean()
    .optional()
    .describe("Let respondents see a summary of everyone's answers. Needs the script"),
  closedMessage: filled().optional().describe("Message shown when the form is closed. Needs the script"),
  linkSpreadsheet: z
    .boolean()
    .optional()
    .describe("Also send every response to a new Google Sheet. Needs the script"),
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
        "Create and publish a ready-made Google Form in English, Arabic, French, Spanish or German. Templates: beta_testers (recruit app testers), event_rsvp (attendance), feedback_survey (satisfaction and suggestions), intake_form (client or service requests). Returns the same links as create_google_form. Use create_google_form when the user lists their own questions or needs another language.",
      inputSchema: {
        template: z.enum(TEMPLATE_NAMES).describe("Which template to use"),
        language: z
          .enum(TEMPLATE_LANGUAGES)
          .optional()
          .default("en")
          .describe("en English, ar Arabic, fr French, es Spanish, de German"),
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
      description: `Change an existing form's title, description or settings, or add questions, sections, pictures and videos with addQuestions. To change, move or delete something already in the form, use edit_form_items. ${OWNER_STEP_NOTE}`,
      inputSchema: {
        formId: formIdSchema,
        title: filled().optional().describe("New title shown to respondents"),
        documentTitle: filled().optional().describe("New file name in Google Drive"),
        description: z.string().optional().describe("New text under the title. Empty to remove it"),
        addQuestions: someOf(QuestionSchema).optional().describe("New questions, sections or content to add"),
        position: whole(1, 1000)
          .optional()
          .describe("Where addQuestions go: 1 is the first place (default: the end)"),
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
    async ({ formId, documentTitle, ...input }) =>
      audited("update_google_form", async () => {
        if (documentTitle !== undefined) await renameFormFile(accessToken, formId, documentTitle);
        const onlyRename =
          documentTitle !== undefined && Object.values(input).every((value) => value === undefined);
        return toJson(
          onlyRename ? { formId, documentTitle } : await editGoogleForm(accessToken, formId, input)
        );
      })
  );

  server.registerTool(
    "edit_form_items",
    {
      title: "Edit Form Items",
      description:
        "Change, move or delete questions, sections, pictures and videos already in a form. Only the fields you give change. All changes succeed together or none do. Deleting a question also hides its answers, so confirm that with the user first.",
      inputSchema: {
        formId: formIdSchema,
        changes: someOf(
          z.object({
            item: filled().describe("Item ID from get_google_form, or the item's exact title"),
            action: z.enum(["update", "move", "delete"]).describe("What to do with the item"),
            position: whole(1, 1000).optional().describe("move: new place, where 1 is the first"),
            title: filled().optional().describe("New question or heading"),
            description: z.string().optional().describe("New helper text. Empty to remove it"),
            required: z.boolean().optional().describe("Whether respondents must answer"),
            options: z.array(filled()).optional().describe("The full new list of choices, in order"),
            addOther: z.boolean().optional().describe("Add or remove the Other choice"),
            shuffleOptions: z.boolean().optional().describe("Show the choices in random order"),
            goTo: z
              .array(z.string())
              .optional()
              .describe("Where each option leads: next, submit, restart, or a section's exact title"),
            imageUrl: z.string().optional().describe("New picture (public https address). Empty to remove it"),
            videoUrl: z.string().optional().describe("New YouTube link for a video"),
            points: whole(0, 10_000).optional().describe("Quiz: points for a correct answer"),
            correctAnswers: z.array(filled()).optional().describe("Quiz: the correct answers"),
          })
        ).describe("Changes, applied in order"),
      },
      annotations: { ...CREATES, destructiveHint: true },
    },
    async ({ formId, changes }) =>
      audited("edit_form_items", async () => toJson(await editFormItems(accessToken, formId, changes)))
  );

  server.registerTool(
    "list_my_forms",
    {
      title: "List My Forms",
      description:
        "List the user's forms made with this app, newest change first, with their form IDs. Use it to find a form by name. Google does not show this app forms made elsewhere.",
      inputSchema: {
        nameContains: filled().optional().describe("Only forms whose file name contains this"),
        inTrash: z.boolean().optional().default(false).describe("List deleted forms that can still be restored"),
        pageToken: z.string().optional().describe("nextPageToken from the previous call"),
      },
      annotations: READ_ONLY,
    },
    async (args) => audited("list_my_forms", async () => toJson(await listForms(accessToken, args)))
  );

  server.registerTool(
    "copy_google_form",
    {
      title: "Copy Google Form",
      description:
        "Duplicate a form made with this app, without its responses. A copy keeps what only Google's own editor can add, such as the theme and file upload questions, so it is the way to reuse them: copy a form prepared once by hand, then change its title and questions. If a warning is returned, tell the user.",
      inputSchema: {
        formId: formIdSchema,
        documentTitle: filled().optional().describe("File name of the copy (default: Copy of ...)"),
        title: filled().optional().describe("Title shown to respondents on the copy"),
        publish: z.boolean().optional().default(false).describe("Publish the copy now"),
      },
      annotations: CREATES,
    },
    async (args) =>
      audited("copy_google_form", async () =>
        toJson(
          await createFormOnce(context.userId, ["copy", args], async () => {
            const { formId, name } = await copyFormFile(
              accessToken,
              args.formId,
              args.documentTitle ?? args.title
            );
            const result = { formId, title: name, editUrl: `https://docs.google.com/forms/d/${formId}/edit` };
            // The copy exists from here on, so report its ID whatever happens next.
            try {
              await setFormPublishSettings(accessToken, formId, args.publish, args.publish);
              if (args.title) await editGoogleForm(accessToken, formId, { title: args.title });
              const form = await getGoogleForm(accessToken, formId);
              const warning = uploadFolderStep(form);
              return {
                ...result,
                responderUri: String(form.responderUri),
                published: args.publish,
                ...(warning ? { warning } : {}),
              };
            } catch (error) {
              return {
                ...result,
                responderUri: `https://docs.google.com/forms/d/${formId}/viewform`,
                published: args.publish,
                warning: `The copy was made, but finishing it failed. Check it with get_google_form. ${error instanceof Error ? error.message : ""}`,
              };
            }
          })
        )
      )
  );

  server.registerTool(
    "delete_google_form",
    {
      title: "Delete Google Form",
      description:
        "Move a form made with this app, and its responses, to the Google Drive trash, or restore it. Google keeps it there for 30 days. Confirm the form's name with the user before deleting.",
      inputSchema: {
        formId: formIdSchema,
        restore: z.boolean().optional().default(false).describe("true brings a deleted form back"),
      },
      annotations: { ...CREATES, destructiveHint: true, idempotentHint: true },
    },
    async ({ formId, restore }) =>
      audited("delete_google_form", async () =>
        toJson(await setFormTrashed(accessToken, formId, !restore))
      )
  );

  const emailList = z.array(
    z.string().refine((value) => /^[^@\s]+@[^@\s]+$/.test(value), "Not an email address")
  );
  server.registerTool(
    "share_google_form",
    {
      title: "Share Google Form",
      description:
        "Choose who can edit a form made with this app and who can answer it, then return who has access. Give only formId to see the current access. Confirm the addresses with the user first. The form must also be published before anyone can answer.",
      inputSchema: {
        formId: formIdSchema,
        editors: emailList.optional().describe("Emails to add as co-editors, who can change the form and see responses"),
        responders: emailList.optional().describe("Emails to allow to answer, for a form that is not open to everyone"),
        remove: emailList.optional().describe("Emails that lose all access"),
        anyoneCanRespond: z
          .boolean()
          .optional()
          .describe("true: anyone with the link can answer. false: only the people added"),
        sendEmail: z.boolean().optional().default(false).describe("Let Google email the people added"),
        message: z.string().optional().describe("Text for that email"),
      },
      annotations: { ...CREATES, destructiveHint: true, idempotentHint: true },
    },
    async ({ formId, ...input }) =>
      audited("share_google_form", async () => toJson(await shareForm(accessToken, formId, input)))
  );

  server.registerTool(
    "get_share_links",
    {
      title: "Get Share Links",
      description:
        "Get ready-made ways to send a form to people: WhatsApp, Telegram and email links, website embed code, and optionally a link with some answers already filled in. Sends nothing itself.",
      inputSchema: {
        formId: formIdSchema,
        prefill: z
          .array(
            z.object({
              question: filled().describe("Exact question title"),
              answer: z.string().describe("Answer to fill in"),
            })
          )
          .optional()
          .describe("Answers to fill in for the person"),
      },
      annotations: READ_ONLY,
    },
    async ({ formId, prefill }) =>
      audited("get_share_links", async () =>
        toJson({ formId, ...buildShareLinks(await getGoogleForm(accessToken, formId), prefill) })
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
    "analyze_responses",
    {
      title: "Analyze Responses",
      description:
        "Go deeper than summarize_responses: responses per day, the questions people skip most, Net Promoter Score for 0 to 10 scales, and a side-by-side comparison of groups, such as satisfaction by city. Use it for questions such as 'how do new and returning customers differ?' or 'how did this week go?'. Small groups can mislead, so tell the user when a group has few responses.",
      inputSchema: {
        formId: formIdSchema,
        groupBy: filled()
          .optional()
          .describe("Exact title of the question whose answers form the groups, best a choice question"),
        from: filled().optional().describe("First day to include, YYYY-MM-DD"),
        to: filled().optional().describe("Last day to include, YYYY-MM-DD"),
        timeZone: filled().optional().default("UTC").describe("Time zone for days, such as Africa/Cairo"),
      },
      annotations: READ_ONLY,
    },
    async ({ formId, ...options }) =>
      audited("analyze_responses", async () => {
        const [form, all] = await Promise.all([
          getGoogleForm(accessToken, formId),
          listAllGoogleFormResponses(accessToken, formId),
        ]);
        return toJson({ formId, ...analyzeResponses(form, all, options) });
      })
  );

  server.registerTool(
    "grade_quiz",
    {
      title: "Quiz Results",
      description:
        "Get the results of a quiz: each person's score, percentage and pass or fail, the class average, and for each question how many got it right and the usual wrong answers. Uses the points Google awarded. Written answers without an answer key are listed under needsReview, and someone whose result depends on them is undecided. Google allows points to be changed only in its own editor.",
      inputSchema: {
        formId: formIdSchema,
        passPercent: whole(0, 100).optional().default(60).describe("Percentage needed to pass, 0 to 100"),
        nameQuestion: filled()
          .optional()
          .describe("Exact title of the question that asks for the person's name, to show it in the results"),
        maxPeople: whole(0, 500)
          .optional()
          .default(100)
          .describe("Most people to list, best score first. 0 gives only the totals"),
      },
      annotations: READ_ONLY,
    },
    async ({ formId, ...options }) =>
      audited("grade_quiz", async () => {
        const [form, all] = await Promise.all([
          getGoogleForm(accessToken, formId),
          listAllGoogleFormResponses(accessToken, formId),
        ]);
        return toJson({ formId, ...gradeQuiz(form, all, options) });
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
