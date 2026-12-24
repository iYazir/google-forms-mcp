import type { ResponsesPage } from "./formsClient.js";
import { questionLabels } from "./formsClient.js";

interface Question {
  questionId?: string;
  choiceQuestion?: { type?: string; options?: Array<{ value?: string; isOther?: boolean }> };
  scaleQuestion?: { low?: number; high?: number; lowLabel?: string; highLabel?: string };
  ratingQuestion?: { ratingScaleLevel?: number };
  textQuestion?: { paragraph?: boolean };
  dateQuestion?: object;
  timeQuestion?: object;
  fileUploadQuestion?: object;
}
interface Item {
  questionItem?: { question?: Question };
  questionGroupItem?: {
    questions?: Question[];
    grid?: { columns?: Question["choiceQuestion"] };
  };
}
interface Answer {
  textAnswers?: { answers?: Array<{ value?: string }> };
  fileUploadAnswers?: { answers?: Array<{ fileId?: string; fileName?: string }> };
}

export interface QuestionSummary {
  question: string;
  type: string;
  answered: number;
  skipped: number;
  /** Percentages are of the people who answered, so checkboxes can pass 100 in total. */
  counts?: Array<{ value: string; count: number; percent: number }>;
  average?: number;
  scale?: { low: number; high: number; lowLabel?: string; highLabel?: string };
  otherAnswers?: string[];
  textAnswers?: string[];
  moreAnswersNotShown?: number;
}

const CHOICE_NAMES: Record<string, string> = {
  RADIO: "multiple_choice",
  CHECKBOX: "checkbox",
  DROP_DOWN: "dropdown",
};
const round = (value: number, places: number) => Number(value.toFixed(places));

function questionType(q: Question): string {
  if (q.choiceQuestion) return CHOICE_NAMES[q.choiceQuestion.type ?? ""] ?? "multiple_choice";
  if (q.scaleQuestion) return "scale";
  if (q.ratingQuestion) return "rating";
  if (q.dateQuestion) return "date";
  if (q.timeQuestion) return "time";
  if (q.fileUploadQuestion) return "file_upload";
  return q.textQuestion?.paragraph ? "paragraph" : "short_text";
}

function summarizeQuestion(
  label: string,
  q: Question,
  /** One list per person who answered. */
  people: string[][],
  total: number,
  maxTextAnswers: number
): QuestionSummary {
  const summary: QuestionSummary = {
    question: label,
    type: questionType(q),
    answered: people.length,
    skipped: total - people.length,
  };
  const listed = (values: string[]) => {
    if (values.length > maxTextAnswers) {
      summary.moreAnswersNotShown = values.length - maxTextAnswers;
    }
    return values.slice(0, maxTextAnswers);
  };
  const tally = (values: string[]) =>
    values.map((value) => {
      const count = people.filter((answers) => answers.includes(value)).length;
      return { value, count, percent: people.length ? round((count / people.length) * 100, 1) : 0 };
    });

  if (q.choiceQuestion) {
    const options = (q.choiceQuestion.options ?? []).filter((o) => !o.isOther).map((o) => o.value ?? "");
    summary.counts = tally(options);
    // Free-text "Other" answers, and answers to options deleted since.
    const other = people.flat().filter((value) => !options.includes(value));
    if (other.length > 0) summary.otherAnswers = listed(other);
    return summary;
  }
  if (q.scaleQuestion || q.ratingQuestion) {
    const { low = 0, high = 5, lowLabel, highLabel } =
      q.scaleQuestion ?? { low: 1, high: q.ratingQuestion?.ratingScaleLevel };
    summary.scale = { low, high, ...(lowLabel ? { lowLabel } : {}), ...(highLabel ? { highLabel } : {}) };
    summary.counts = tally(Array.from({ length: high - low + 1 }, (_, i) => String(low + i)));
    const numbers = people.flat().map(Number).filter(Number.isFinite);
    if (numbers.length > 0) {
      summary.average = round(numbers.reduce((a, b) => a + b, 0) / numbers.length, 2);
    }
    return summary;
  }
  summary.textAnswers = listed(people.map((answers) => answers.join(", ")));
  return summary;
}

export function summarizeResponses(
  form: Record<string, unknown>,
  { responses = [] }: ResponsesPage,
  maxTextAnswers = 50
) {
  const labels = questionLabels(form);
  const answersTo = (questionId: string) =>
    responses.flatMap((response) => {
      const answer = (response.answers as Record<string, Answer> | undefined)?.[questionId];
      const values = [
        ...(answer?.textAnswers?.answers ?? []).map((a) => a.value),
        ...(answer?.fileUploadAnswers?.answers ?? []).map((a) => a.fileName ?? a.fileId),
      ].filter((value): value is string => Boolean(value));
      return values.length > 0 ? [values] : [];
    });

  const questions = ((form.items as Item[] | undefined) ?? []).flatMap((item) => {
    const group = item.questionGroupItem;
    return [
      ...(item.questionItem?.question ? [item.questionItem.question] : []),
      ...(group?.questions ?? []).map((q) => ({ ...q, choiceQuestion: group?.grid?.columns })),
    ];
  });
  const scores = responses.map((r) => r.totalScore).filter((s): s is number => typeof s === "number");

  return {
    title: (form.info as { title?: string } | undefined)?.title,
    totalResponses: responses.length,
    ...(scores.length > 0
      ? { averageScore: round(scores.reduce((a, b) => a + b, 0) / scores.length, 2) }
      : {}),
    questions: questions.flatMap((q) =>
      q.questionId
        ? [
            summarizeQuestion(
              labels.get(q.questionId) ?? q.questionId,
              q,
              answersTo(q.questionId),
              responses.length,
              maxTextAnswers
            ),
          ]
        : []
    ),
  };
}
