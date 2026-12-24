import { OwnerOptions, OwnerStep, QuestionValidation, buildOwnerStep } from "./ownerScript.js";
import {
  QuestionInput,
  Section,
  ValidationInput,
  buildItemRequests,
  buildQuestionItem,
  isGraded,
} from "./questions.js";

export { buildQuestionItem };
export type { QuestionInput };

const FORMS_API_BASE = "https://forms.googleapis.com/v1";

export interface CreateFormInput extends FormSettingsInput {
  title: string;
  documentTitle?: string;
  description?: string;
  questions: QuestionInput[];
  publish?: boolean;
}

export const EMAIL_COLLECTION = {
  none: "DO_NOT_COLLECT",
  verified: "VERIFIED",
  responder_input: "RESPONDER_INPUT",
} as const;

/** The settings in OwnerOptions need the owner's script; see ownerScript.ts. */
export interface FormSettingsInput extends OwnerOptions {
  isQuiz?: boolean;
  emailCollection?: keyof typeof EMAIL_COLLECTION;
}

export interface CreatedFormResult {
  formId: string;
  title: string;
  responderUri: string;
  editUrl: string;
  published: boolean;
  warning?: string;
  /** Settings that are not active until the owner runs a script. */
  ownerStep?: OwnerStep;
}

export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    detail: string,
    api = "Google Forms"
  ) {
    super(`${api} API error (${status}): ${detail}`);
    this.name = "GoogleApiError";
  }
}

async function formsRequest<T>(
  accessToken: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const response = await fetch(`${FORMS_API_BASE}${path}`, {
    signal: AbortSignal.timeout(30_000),
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new GoogleApiError(
      response.status,
      body?.error?.message ?? "Request failed."
    );
  }

  return (await response.json()) as T;
}

/** Graded questions only work in a quiz, so they turn quiz mode on. */
function resolveQuiz(isQuiz: boolean | undefined, questions: QuestionInput[]) {
  if (!questions.some(isGraded)) return isQuiz;
  if (isQuiz === false) throw new Error("Points, correct answers and feedback need isQuiz: true.");
  return true;
}

function settingsRequests(isQuiz: boolean | undefined, input: FormSettingsInput) {
  const mask = [
    ...(isQuiz === undefined ? [] : ["quizSettings.isQuiz"]),
    ...(input.emailCollection ? ["emailCollectionType"] : []),
  ];
  if (mask.length === 0) return [];
  return [
    {
      updateSettings: {
        settings: {
          ...(isQuiz === undefined ? {} : { quizSettings: { isQuiz } }),
          ...(input.emailCollection
            ? { emailCollectionType: EMAIL_COLLECTION[input.emailCollection] }
            : {}),
        },
        updateMask: mask.join(","),
      },
    },
  ];
}

function questionValidations(questions: QuestionInput[], firstIndex = 0): QuestionValidation[] {
  return questions.flatMap((q, i) => {
    if (!q.validation) return [];
    if (q.type !== "short_text" && q.type !== "paragraph") {
      throw new Error(`Question "${q.title}": validation works only with short_text and paragraph.`);
    }
    return [
      {
        index: firstIndex + i,
        title: q.title,
        paragraph: q.type === "paragraph",
        validation: q.validation,
      },
    ];
  });
}

export async function createGoogleForm(
  accessToken: string,
  input: CreateFormInput
): Promise<CreatedFormResult> {
  // Validate every question first, so bad input does not leave an empty form behind.
  const itemRequests = buildItemRequests(input.questions);
  const isQuiz = resolveQuiz(input.isQuiz, input.questions) || undefined;
  const owner = { ...input, validations: questionValidations(input.questions) };
  buildOwnerStep("", owner);

  const created = await formsRequest<{
    formId: string;
    responderUri?: string;
    publishSettings?: { publishState?: { isPublished?: boolean } };
  }>(accessToken, "/forms", {
    method: "POST",
    body: JSON.stringify({
      info: {
        title: input.title,
        documentTitle: input.documentTitle ?? input.title,
      },
    }),
  });

  const formId = created.formId;
  const requests: Record<string, unknown>[] = [];

  if (input.description) {
    requests.push({
      updateFormInfo: {
        info: { description: input.description },
        updateMask: "description",
      },
    });
  }

  requests.push(...settingsRequests(isQuiz, input));

  requests.push(...itemRequests);

  let responderUri =
    created.responderUri ?? `https://docs.google.com/forms/d/${formId}/viewform`;

  const result = {
    formId,
    title: input.title,
    editUrl: `https://docs.google.com/forms/d/${formId}/edit`,
  };
  const ownerStep = buildOwnerStep(formId, owner);

  const publish = input.publish ?? true;
  const publishedByDefault = created.publishSettings?.publishState?.isPublished ?? false;

  // Google can create forms already open to the public, so unpublish explicitly,
  // and do it before any content is added.
  if (!publish) {
    try {
      await setFormPublishSettings(accessToken, formId, false, false);
    } catch (error) {
      return {
        ...result,
        responderUri,
        published: true,
        warning: `An empty form was created but could not be unpublished, so it may be public. No questions were added. Unpublish it with set_form_publish_settings, then add questions with update_google_form. ${describeError(error)}`,
      };
    }
  }

  // The form exists from here on. Report failures along with its ID, so that the
  // caller repairs this form instead of creating a duplicate.
  if (requests.length > 0) {
    try {
      const updated = await formsRequest<{ form?: { responderUri?: string } }>(
        accessToken,
        `/forms/${encodeURIComponent(formId)}:batchUpdate`,
        {
          method: "POST",
          body: JSON.stringify({ includeFormInResponse: true, requests }),
        }
      );
      responderUri = updated.form?.responderUri ?? responderUri;
    } catch (error) {
      return {
        ...result,
        responderUri,
        published: publish && publishedByDefault,
        warning: `The form was created but its questions were not added. Fix it with update_google_form. ${describeError(error)}`,
      };
    }
  }

  if (publish) {
    try {
      await setFormPublishSettings(accessToken, formId, true, true);
    } catch (error) {
      return {
        ...result,
        responderUri,
        published: publishedByDefault,
        ...(ownerStep ? { ownerStep } : {}),
        warning: `The form was created but not published. Retry with set_form_publish_settings. ${describeError(error)}`,
      };
    }
  }

  return {
    ...result,
    responderUri,
    published: publish,
    ...(ownerStep ? { ownerStep } : {}),
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function setFormPublishSettings(
  accessToken: string,
  formId: string,
  isPublished: boolean,
  isAcceptingResponses: boolean
) {
  return formsRequest<Record<string, unknown>>(
    accessToken,
    `/forms/${encodeURIComponent(formId)}:setPublishSettings`,
    {
      method: "POST",
      body: JSON.stringify({
        publishSettings: {
          publishState: {
            isPublished,
            isAcceptingResponses,
          },
        },
      }),
    }
  );
}

export async function updateGoogleForm(
  accessToken: string,
  formId: string,
  requests: Record<string, unknown>[]
) {
  return formsRequest<Record<string, unknown>>(
    accessToken,
    `/forms/${encodeURIComponent(formId)}:batchUpdate`,
    {
      method: "POST",
      body: JSON.stringify({
        includeFormInResponse: true,
        requests,
      }),
    }
  );
}

export interface EditFormInput extends FormSettingsInput {
  /** Raw batchUpdate requests, applied first. */
  requests?: Record<string, unknown>[];
  title?: string;
  description?: string;
  addQuestions?: QuestionInput[];
  /** Where the new questions go. 1 is the first place. Default: the end. */
  position?: number;
  validations?: Array<{ questionTitle: string; validation: ValidationInput }>;
}

interface FormItem {
  itemId?: string;
  title?: string;
  pageBreakItem?: object;
  questionItem?: { question?: { textQuestion?: { paragraph?: boolean } } };
}

/** Applies raw requests and the simpler options together, in one all-or-nothing call. */
export async function editGoogleForm(accessToken: string, formId: string, input: EditFormInput) {
  const raw = input.requests ?? [];
  const added = input.addQuestions ?? [];
  const isQuiz = resolveQuiz(input.isQuiz, added);

  let items: FormItem[] = [];
  if (added.length > 0 || input.validations?.length) {
    items = ((await getGoogleForm(accessToken, formId)).items as FormItem[] | undefined) ?? [];
  }
  // New questions go last, after whatever the raw requests add or delete.
  const end =
    items.length +
    raw.filter((r) => "createItem" in r).length -
    raw.filter((r) => "deleteItem" in r).length;

  const start = input.position === undefined ? end : input.position - 1;
  if (input.position !== undefined && (start < 0 || start > end)) throw new Error(`position must be from 1 to ${end + 1}.`);
  const newItems = buildItemRequests(
    added,
    start,
    items.filter((item) => item.pageBreakItem) as Section[]
  );

  const existing = (input.validations ?? []).map(({ questionTitle, validation }) => {
    const index = items.findIndex(
      (item) => item.title === questionTitle && item.questionItem?.question?.textQuestion
    );
    if (index < 0) {
      throw new Error(`No short_text or paragraph question is titled "${questionTitle}".`);
    }
    const paragraph = items[index].questionItem!.question!.textQuestion!.paragraph ?? false;
    return { index, title: questionTitle, paragraph, validation };
  });
  const ownerStep = buildOwnerStep(formId, {
    ...input,
    validations: [...existing, ...questionValidations(added, start)],
  });

  const info = {
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.description === undefined ? {} : { description: input.description }),
  };
  const requests = [
    ...raw,
    ...(Object.keys(info).length > 0
      ? [{ updateFormInfo: { info, updateMask: Object.keys(info).join(",") } }]
      : []),
    ...settingsRequests(isQuiz, input),
    ...newItems,
  ];
  if (requests.length === 0 && !ownerStep) {
    throw new Error("Nothing to change. Give requests, addQuestions, validations or a setting.");
  }
  const result = requests.length > 0 ? await updateGoogleForm(accessToken, formId, requests) : { formId };
  return { ...result, ...(ownerStep ? { ownerStep } : {}) };
}

export async function getGoogleForm(accessToken: string, formId: string) {
  return formsRequest<Record<string, unknown>>(
    accessToken,
    `/forms/${encodeURIComponent(formId)}`
  );
}

export interface ResponsesPage {
  responses?: Array<Record<string, unknown>>;
  nextPageToken?: string;
}

export async function listGoogleFormResponses(
  accessToken: string,
  formId: string,
  pageSize = 50,
  pageToken?: string
): Promise<ResponsesPage> {
  const params = new URLSearchParams({
    pageSize: String(Math.min(Math.max(pageSize, 1), 5000)),
  });
  if (pageToken) params.set("pageToken", pageToken);
  return formsRequest<ResponsesPage>(
    accessToken,
    `/forms/${encodeURIComponent(formId)}/responses?${params}`
  );
}

export const MAX_EXPORT_RESPONSES = 50_000;

export async function listAllGoogleFormResponses(
  accessToken: string,
  formId: string
): Promise<ResponsesPage> {
  const responses: Array<Record<string, unknown>> = [];
  let pageToken: string | undefined;
  do {
    const page = await listGoogleFormResponses(accessToken, formId, 5000, pageToken);
    responses.push(...(page.responses ?? []));
    pageToken = page.nextPageToken;
    if (responses.length > MAX_EXPORT_RESPONSES) {
      throw new Error(
        `This form has more than ${MAX_EXPORT_RESPONSES} responses. Export it from Google Forms instead.`
      );
    }
  } while (pageToken);
  return { responses };
}

interface FormQuestion {
  questionId?: string;
  rowQuestion?: { title?: string };
}

/** Maps question IDs to unique labels, in form order. */
export function questionLabels(form: Record<string, unknown>): Map<string, string> {
  const labels = new Map<string, string>();
  const used = new Set<string>();
  const add = (question: FormQuestion | undefined, title: string) => {
    if (!question?.questionId) return;
    // Two questions may share a title; without a suffix one would overwrite the other.
    let label = title;
    for (let n = 2; used.has(label); n++) label = `${title} (${n})`;
    used.add(label);
    labels.set(question.questionId, label);
  };

  for (const item of (form.items as Array<Record<string, unknown>> | undefined) ?? []) {
    const title = String(item.title || "Untitled Question");
    add((item.questionItem as { question?: FormQuestion } | undefined)?.question, title);
    const group = item.questionGroupItem as { questions?: FormQuestion[] } | undefined;
    for (const question of group?.questions ?? []) {
      add(question, `${title} [${question.rowQuestion?.title ?? "Row"}]`);
    }
  }
  return labels;
}

interface AnswerValue {
  textAnswers?: { answers?: Array<{ value?: string }> };
  fileUploadAnswers?: { answers?: Array<{ fileId?: string; fileName?: string }> };
}

export interface ReadableResponse {
  responseId: unknown;
  submittedAt: unknown;
  respondentEmail: unknown;
  answers: Record<string, string>;
}

export function formatResponsesReadable(
  form: Record<string, unknown>,
  responsesPayload: ResponsesPage
): ReadableResponse[] {
  const labels = questionLabels(form);
  return (responsesPayload.responses ?? []).map((response) => ({
    responseId: response.responseId,
    submittedAt: response.lastSubmittedTime ?? response.createTime,
    respondentEmail: response.respondentEmail ?? null,
    answers: Object.fromEntries(
      Object.entries((response.answers as Record<string, AnswerValue> | undefined) ?? {}).map(
        ([questionId, answer]) => [
          labels.get(questionId) ?? questionId,
          [
            ...(answer.textAnswers?.answers ?? []).map((a) => a.value),
            ...(answer.fileUploadAnswers?.answers ?? []).map((a) => a.fileName ?? a.fileId),
          ]
            .filter(Boolean)
            .join(", "),
        ]
      )
    ),
  }));
}

function escapeCsv(value: unknown): string {
  let cell = String(value ?? "");
  // Respondents control these cells, and spreadsheets run ones that look like
  // formulas. Plain numbers such as -5 or +966 50 123 4567 are left alone.
  if (/^[=+\-@\t\r]/.test(cell) && !/^[+-]?\d[\d\s.,-]*$/.test(cell)) {
    cell = `'${cell}`;
  }
  return /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** Tells Excel that a CSV is UTF-8. Without it, Arabic text opens as garbled characters. */
export const UTF8_BOM = "\uFEFF";

/** RFC 4180 CSV. `questions` fixes the column order and keeps unanswered questions. */
export function responsesToCsv(rows: ReadableResponse[], questions: Iterable<string> = []): string {
  const columns = [...new Set([...questions, ...rows.flatMap((row) => Object.keys(row.answers))])];
  const lines = [
    ["responseId", "submittedAt", "respondentEmail", ...columns],
    ...rows.map((row) => [
      row.responseId,
      row.submittedAt,
      row.respondentEmail,
      ...columns.map((column) => (Object.hasOwn(row.answers, column) ? row.answers[column] : "")),
    ]),
  ];
  return lines.map((line) => line.map(escapeCsv).join(",")).join("\r\n");
}
