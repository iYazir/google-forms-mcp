import { randomInt } from "node:crypto";

export const QUESTION_TYPES = [
  "short_text",
  "paragraph",
  "multiple_choice",
  "checkbox",
  "dropdown",
  "scale",
  "date",
  "time",
  "duration",
  "rating",
  "multiple_choice_grid",
  "checkbox_grid",
  // These show something and collect no answer.
  "section",
  "text",
  "image",
  "video",
] as const;
export const RATING_ICONS = { star: "STAR", heart: "HEART", thumbs_up: "THUMB_UP" } as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const VALIDATION_TYPES = [
  "email",
  "url",
  "number_range",
  "min_length",
  "max_length",
  "regex",
] as const;

/** Google Forms allows one rule per question. */
export interface ValidationInput {
  type: (typeof VALIDATION_TYPES)[number];
  min?: number;
  max?: number;
  length?: number;
  regex?: string;
  errorText?: string;
}

export interface QuestionInput {
  title: string;
  description?: string;
  type: QuestionType;
  required?: boolean;
  options?: string[];
  scaleLow?: number;
  scaleHigh?: number;
  scaleLowLabel?: string;
  scaleHighLabel?: string;
  includeYear?: boolean;
  includeTime?: boolean;
  ratingIcon?: keyof typeof RATING_ICONS;
  /** Grid questions: one row per question. The options are the columns. */
  rows?: string[];
  addOther?: boolean;
  shuffleOptions?: boolean;
  imageUrl?: string;
  imageAlt?: string;
  /** One per option, in the same order. An empty string means no picture. */
  optionImageUrls?: string[];
  /** One per option: next, submit, restart, or the title of a section. */
  goTo?: string[];
  videoUrl?: string;
  validation?: ValidationInput;
  points?: number;
  correctAnswers?: string[];
  feedbackCorrect?: string;
  feedbackIncorrect?: string;
  feedbackGeneral?: string;
}

const CHOICE_TYPES = {
  multiple_choice: "RADIO",
  checkbox: "CHECKBOX",
  dropdown: "DROP_DOWN",
} as const;
const isChoice = (type: QuestionType): type is keyof typeof CHOICE_TYPES => type in CHOICE_TYPES;

export const isGraded = (q: QuestionInput): boolean =>
  q.points !== undefined ||
  q.correctAnswers !== undefined ||
  q.feedbackCorrect !== undefined ||
  q.feedbackIncorrect !== undefined ||
  q.feedbackGeneral !== undefined;

function buildGrading(q: QuestionInput): Record<string, unknown> {
  const fail = (reason: string) => new Error(`Question "${q.title}": ${reason}`);
  const answers = q.correctAnswers ?? [];
  if (answers.length > 0) {
    if (!isChoice(q.type) && q.type !== "short_text") {
      throw fail("correctAnswers works only with choice and short_text questions.");
    }
    const unknown = isChoice(q.type) && answers.find((a) => !q.options?.includes(a));
    if (unknown) throw fail(`the correct answer "${unknown}" is not one of its options.`);
  }
  if ((q.feedbackCorrect || q.feedbackIncorrect) && !(isChoice(q.type) && answers.length > 0)) {
    throw fail(
      "feedbackCorrect and feedbackIncorrect need a choice question with correctAnswers. Use feedbackGeneral instead."
    );
  }
  return {
    pointValue: q.points ?? (answers.length > 0 ? 1 : 0),
    ...(answers.length > 0
      ? { correctAnswers: { answers: answers.map((value) => ({ value })) } }
      : {}),
    ...(q.feedbackCorrect ? { whenRight: { text: q.feedbackCorrect } } : {}),
    ...(q.feedbackIncorrect ? { whenWrong: { text: q.feedbackIncorrect } } : {}),
    ...(q.feedbackGeneral ? { generalFeedback: { text: q.feedbackGeneral } } : {}),
  };
}

const CONTENT_TYPES: readonly QuestionType[] = ["section", "text", "image", "video"];
const GRID_TYPES = { multiple_choice_grid: "RADIO", checkbox_grid: "CHECKBOX" } as const;
const isGrid = (type: QuestionType): type is keyof typeof GRID_TYPES => type in GRID_TYPES;

/** Google downloads the picture itself, so it must be on the public web. */
export function buildImage(url: string, altText?: string) {
  if (!/^https:\/\/[^\s]+$/i.test(url)) {
    throw new Error("Pictures need a public https:// address that Google can download.");
  }
  return { sourceUri: url, ...(altText ? { altText } : {}) };
}

export function buildVideo(url: string) {
  const host = URL.canParse(url) ? new URL(url).hostname.replace(/^(www|m)\./, "") : "";
  if (host !== "youtube.com" && host !== "youtu.be") throw new Error("videoUrl must be a YouTube link.");
  return { youtubeUri: url };
}

/** Rejects fields that the type would silently ignore. */
function checkFields(q: QuestionInput) {
  const need = (ok: boolean, given: unknown, reason: string) => {
    if (given !== undefined && !ok) throw new Error(`Question "${q.title}": ${reason}`);
  };
  const choice = isChoice(q.type);
  need(isGrid(q.type), q.rows, "rows works only with grid questions.");
  need(choice || isGrid(q.type), q.options, "options works only with choice and grid questions.");
  need(choice || isGrid(q.type), q.shuffleOptions, "shuffleOptions works only with choice and grid questions.");
  need(q.type === "multiple_choice" || q.type === "checkbox", q.addOther || undefined,
    "addOther works only with multiple_choice and checkbox.");
  need(q.type === "multiple_choice" || q.type === "checkbox", q.optionImageUrls,
    "optionImageUrls works only with multiple_choice and checkbox.");
  need(q.type === "multiple_choice" || q.type === "dropdown", q.goTo,
    "goTo works only with multiple_choice and dropdown.");
  need(q.type === "rating", q.ratingIcon, "ratingIcon works only with rating questions.");
  need(q.type === "video", q.videoUrl, "videoUrl works only with the video type.");
  need(!["section", "text", "video"].includes(q.type), q.imageUrl,
    "a picture cannot be attached to this type. Add a separate image item.");
  for (const [name, list] of [["optionImageUrls", q.optionImageUrls], ["goTo", q.goTo]] as const) {
    need(list?.length === q.options?.length, list, `${name} needs one entry for each option.`);
  }
  if (CONTENT_TYPES.includes(q.type) || isGrid(q.type)) {
    need(false, isGraded(q) || undefined, "this type cannot have points, correct answers or feedback.");
  }
  if (CONTENT_TYPES.includes(q.type)) need(!q.required, q.required, "this type collects no answer, so it cannot be required.");
}

export function buildQuestionItem(q: QuestionInput): Record<string, unknown> {
  checkFields(q);
  const text = { title: q.title, ...(q.description ? { description: q.description } : {}) };
  const image = q.imageUrl === undefined ? {} : { image: buildImage(q.imageUrl, q.imageAlt) };
  switch (q.type) {
    case "section":
      return { ...text, pageBreakItem: {} };
    case "text":
      return { ...text, textItem: {} };
    case "image":
      if (!q.imageUrl) throw new Error(`Image "${q.title}" needs imageUrl.`);
      return { ...text, imageItem: image };
    case "video":
      if (!q.videoUrl) throw new Error(`Video "${q.title}" needs videoUrl.`);
      return { ...text, videoItem: { video: buildVideo(q.videoUrl) } };
    case "multiple_choice_grid":
    case "checkbox_grid":
      if (!q.rows?.length || !q.options?.length) {
        throw new Error(`Grid "${q.title}" needs rows, and options for its columns.`);
      }
      return {
        ...text,
        questionGroupItem: {
          ...image,
          questions: q.rows.map((title) => ({ required: q.required ?? false, rowQuestion: { title } })),
          grid: {
            columns: { type: GRID_TYPES[q.type], options: q.options.map((value) => ({ value })) },
            ...(q.shuffleOptions ? { shuffleQuestions: true } : {}),
          },
        },
      };
  }

  const baseQuestion: Record<string, unknown> = {
    required: q.required ?? false,
  };

  switch (q.type) {
    case "short_text":
    case "paragraph":
      baseQuestion.textQuestion = { paragraph: q.type === "paragraph" };
      break;
    case "multiple_choice":
    case "checkbox":
    case "dropdown": {
      const options: Array<Record<string, unknown>> = (q.options ?? []).map((value, i) => ({
        value,
        ...(q.optionImageUrls?.[i] ? { image: buildImage(q.optionImageUrls[i]) } : {}),
      }));
      if (options.length === 0) {
        throw new Error(
          `Question "${q.title}" of type "${q.type}" requires at least one option.`
        );
      }
      if (q.addOther) options.push({ isOther: true });
      baseQuestion.choiceQuestion = {
        type: CHOICE_TYPES[q.type],
        options,
        ...(q.shuffleOptions ? { shuffle: true } : {}),
      };
      break;
    }
    case "scale": {
      const low = q.scaleLow ?? 1;
      const high = q.scaleHigh ?? 5;
      if (![0, 1].includes(low) || high < 2 || high > 10) {
        throw new Error(
          `Question "${q.title}": scaleLow must be 0 or 1, and scaleHigh from 2 to 10.`
        );
      }
      baseQuestion.scaleQuestion = {
        low,
        high,
        ...(q.scaleLowLabel ? { lowLabel: q.scaleLowLabel } : {}),
        ...(q.scaleHighLabel ? { highLabel: q.scaleHighLabel } : {}),
      };
      break;
    }
    case "date":
      baseQuestion.dateQuestion = {
        includeYear: q.includeYear ?? true,
        includeTime: q.includeTime ?? false,
      };
      break;
    case "time":
    case "duration":
      baseQuestion.timeQuestion = { duration: q.type === "duration" };
      break;
    case "rating": {
      const levels = q.scaleHigh ?? 5;
      if (levels < 3 || levels > 10) throw new Error(`Question "${q.title}": a rating has 3 to 10 levels.`);
      baseQuestion.ratingQuestion = {
        ratingScaleLevel: levels,
        iconType: RATING_ICONS[q.ratingIcon ?? "star"],
      };
      break;
    }
  }

  if (isGraded(q)) baseQuestion.grading = buildGrading(q);

  return { ...text, questionItem: { question: baseQuestion, ...image } };
}

/** Google accepts only IDs that fit a positive 32-bit integer, written as 8 hex digits. */
const newItemId = () => randomInt(1, 0x7fffffff).toString(16).padStart(8, "0");

export interface Section {
  itemId: string;
  title: string;
}

const GO_TO_ACTIONS: Record<string, string> = {
  next: "NEXT_SECTION",
  submit: "SUBMIT_FORM",
  restart: "RESTART_FORM",
};

/** Where an answer leads: next, submit, restart, or a section's exact title. */
export function buildGoTo(target: string, sections: Section[]) {
  if (Object.hasOwn(GO_TO_ACTIONS, target)) return { goToAction: GO_TO_ACTIONS[target] };
  const section = sections.find((s) => s.title === target);
  if (!section) throw new Error(`goTo: no section is titled "${target}".`);
  return { goToSectionId: section.itemId };
}

/**
 * Requests that add the items from `start` on. Answers can lead to a section that
 * comes later, so sections get their IDs here and the links are added at the end.
 */
export function buildItemRequests(questions: QuestionInput[], start = 0, existing: Section[] = []) {
  const items = questions.map((q) => ({
    ...(q.type === "section" ? { itemId: newItemId() } : {}),
    ...buildQuestionItem(q),
  })) as Array<
    Partial<Section> & {
      pageBreakItem?: object;
      questionItem?: {
        question: { choiceQuestion: { type: string; options: Array<Record<string, unknown>> } };
      };
    }
  >;
  const sections = [
    ...items.flatMap((item) => (item.pageBreakItem ? [item as Section] : [])),
    ...existing,
  ];
  const links = questions.flatMap((q, i) => {
    if (!q.goTo) return [];
    const choice = items[i].questionItem!.question.choiceQuestion;
    const options = choice.options.map((option, n) =>
      n < q.goTo!.length ? { ...option, ...buildGoTo(q.goTo![n], sections) } : option
    );
    return [
      {
        updateItem: {
          item: { questionItem: { question: { choiceQuestion: { type: choice.type, options } } } },
          location: { index: start + i },
          updateMask: "questionItem.question.choiceQuestion.options",
        },
      },
    ];
  });
  return [
    ...items.map((item, i) => ({ createItem: { item, location: { index: start + i } } })),
    ...links,
  ];
}
