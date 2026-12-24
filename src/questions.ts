export const QUESTION_TYPES = [
  "short_text",
  "paragraph",
  "multiple_choice",
  "checkbox",
  "dropdown",
  "scale",
  "date",
  "time",
] as const;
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

export function buildQuestionItem(q: QuestionInput): Record<string, unknown> {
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
      const options = (q.options ?? []).map((value) => ({ value }));
      if (options.length === 0) {
        throw new Error(
          `Question "${q.title}" of type "${q.type}" requires at least one option.`
        );
      }
      baseQuestion.choiceQuestion = { type: CHOICE_TYPES[q.type], options };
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
      baseQuestion.timeQuestion = { duration: false };
      break;
  }

  if (isGraded(q)) baseQuestion.grading = buildGrading(q);

  return {
    title: q.title,
    ...(q.description ? { description: q.description } : {}),
    questionItem: {
      question: baseQuestion,
    },
  };
}
