import type { ResponsesPage } from "./formsClient.js";
import { questionLabels } from "./formsClient.js";
import { summarizeResponses } from "./summary.js";

interface Answer {
  grade?: { score?: number; correct?: boolean };
  textAnswers?: { answers?: Array<{ value?: string }> };
}
interface Response {
  responseId?: string;
  createTime?: string;
  lastSubmittedTime?: string;
  respondentEmail?: string;
  totalScore?: number;
  answers?: Record<string, Answer>;
}
interface GradedQuestion {
  questionId?: string;
  grading?: { pointValue?: number; correctAnswers?: { answers?: Array<{ value?: string }> } };
}
interface Item {
  questionItem?: { question?: GradedQuestion };
  questionGroupItem?: { questions?: GradedQuestion[] };
}

const round = (value: number, places = 1) => Number(value.toFixed(places));
const percentOf = (part: number, whole: number) => (whole > 0 ? round((part / whole) * 100) : 0);
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const valuesOf = (answer?: Answer) =>
  (answer?.textAnswers?.answers ?? []).map((a) => a.value ?? "").filter(Boolean);
const submittedAt = (r: Response) => r.lastSubmittedTime ?? r.createTime ?? "";

function findQuestion(labels: Map<string, string>, title: string): string {
  for (const [id, label] of labels) if (label === title) return id;
  throw new Error(`No question is titled "${title}". Titles must match exactly.`);
}

export interface GradeOptions {
  passPercent?: number;
  nameQuestion?: string;
  maxPeople?: number;
}

/** Turns a quiz's responses into a results list and shows which questions people got wrong. */
export function gradeQuiz(
  form: Record<string, unknown>,
  page: ResponsesPage,
  { passPercent = 60, nameQuestion, maxPeople = 100 }: GradeOptions = {}
) {
  const settings = form.settings as { quizSettings?: { isQuiz?: boolean } } | undefined;
  if (!settings?.quizSettings?.isQuiz) {
    throw new Error("This form is not a quiz. Use summarize_responses or analyze_responses instead.");
  }
  const responses = (page.responses ?? []) as Response[];
  const labels = questionLabels(form);
  const nameId = nameQuestion === undefined ? undefined : findQuestion(labels, nameQuestion);

  const graded = ((form.items as Item[] | undefined) ?? [])
    .flatMap((item) => [
      ...(item.questionItem?.question ? [item.questionItem.question] : []),
      ...(item.questionGroupItem?.questions ?? []),
    ])
    .flatMap((q) => {
      const points = q.grading?.pointValue ?? 0;
      if (!q.questionId || points <= 0) return [];
      const key = (q.grading?.correctAnswers?.answers ?? []).map((a) => a.value ?? "");
      return [{ id: q.questionId, label: labels.get(q.questionId) ?? q.questionId, points, key }];
    });
  if (graded.length === 0) throw new Error("No question in this quiz has points, so there is nothing to grade.");
  const maxScore = graded.reduce((sum, q) => sum + q.points, 0);

  /** Google leaves out zero scores, so a missing score is a zero only when there is an answer key. */
  const awaitsReview = (q: (typeof graded)[number], answer?: Answer) =>
    q.key.length === 0 && valuesOf(answer).length > 0 && answer?.grade?.score === undefined;

  const people = responses.map((r) => {
    const waiting = graded.filter((q) => awaitsReview(q, r.answers?.[q.id]));
    const score =
      r.totalScore ?? graded.reduce((sum, q) => sum + (r.answers?.[q.id]?.grade?.score ?? 0), 0);
    const best = score + waiting.reduce((sum, q) => sum + q.points, 0);
    const passes = (points: number) => (points / maxScore) * 100 >= passPercent;
    return {
      ...(nameId ? { name: valuesOf(r.answers?.[nameId]).join(", ") || null } : {}),
      email: r.respondentEmail ?? null,
      responseId: r.responseId,
      submittedAt: submittedAt(r),
      score: round(score, 2),
      percent: percentOf(score, maxScore),
      // Not decided while ungraded answers could still change it.
      result: passes(score) ? "pass" : passes(best) ? "undecided" : "fail",
      ...(waiting.length > 0 ? { needsReview: waiting.map((q) => q.label) } : {}),
    };
  });
  people.sort((a, b) => b.score - a.score);

  const questions = graded.map((q) => {
    const answers = responses.map((r) => r.answers?.[q.id]);
    const waiting = answers.filter((a) => awaitsReview(q, a)).length;
    const right = answers.filter((a) => a?.grade?.correct ?? a?.grade?.score === q.points).length;
    const wrong = new Map<string, number>();
    if (q.key.length > 0) {
      for (const answer of answers) {
        const given = valuesOf(answer);
        if (given.length === 0 || (answer?.grade?.correct ?? answer?.grade?.score === q.points)) continue;
        const text = given.join(", ");
        wrong.set(text, (wrong.get(text) ?? 0) + 1);
      }
    }
    return {
      question: q.label,
      points: q.points,
      ...(q.key.length > 0 ? { correctAnswers: q.key } : {}),
      correct: right,
      correctPercent: percentOf(right, responses.length - waiting),
      unanswered: answers.filter((a) => valuesOf(a).length === 0).length,
      ...(waiting > 0 ? { needsReview: waiting } : {}),
      ...(wrong.size > 0
        ? {
            commonWrongAnswers: [...wrong]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 3)
              .map(([answer, count]) => ({ answer, count })),
          }
        : {}),
    };
  });

  const scores = people.map((p) => p.score);
  const middle = Math.floor(scores.length / 2);
  return {
    title: (form.info as { title?: string } | undefined)?.title,
    maxScore,
    passPercent,
    totalResponses: people.length,
    ...(people.length > 0
      ? {
          averageScore: round(mean(scores), 2),
          averagePercent: percentOf(mean(scores), maxScore),
          medianScore: round(
            scores.length % 2 ? scores[middle] : (scores[middle - 1] + scores[middle]) / 2,
            2
          ),
          highestScore: scores[0],
          lowestScore: scores.at(-1),
          passed: people.filter((p) => p.result === "pass").length,
          failed: people.filter((p) => p.result === "fail").length,
          undecided: people.filter((p) => p.result === "undecided").length,
          hardestQuestions: [...questions]
            // Nobody has marked these answers yet, so their difficulty is unknown.
            .filter((q) => !q.needsReview || q.needsReview + q.unanswered < people.length)
            .sort((a, b) => a.correctPercent - b.correctPercent)
            .slice(0, 3)
            .map((q) => q.question),
        }
      : {}),
    questions,
    people: people.slice(0, maxPeople),
    ...(people.length > maxPeople ? { morePeopleNotShown: people.length - maxPeople } : {}),
  };
}

export interface AnalyzeOptions {
  groupBy?: string;
  /** Inclusive calendar days, YYYY-MM-DD, in `timeZone`. */
  from?: string;
  to?: string;
  timeZone?: string;
}

const MAX_GROUPS = 12;
const MAX_DAYS = 60;

/** Trends over time, drop-off, Net Promoter Score and a comparison between groups of people. */
export function analyzeResponses(
  form: Record<string, unknown>,
  page: ResponsesPage,
  { groupBy, from, to, timeZone = "UTC" }: AnalyzeOptions = {}
) {
  let format: Intl.DateTimeFormat;
  try {
    // The en-CA locale writes dates as YYYY-MM-DD.
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    throw new Error(`"${timeZone}" is not a time zone. Use a name such as Africa/Cairo or Europe/London.`);
  }
  for (const day of [from, to]) {
    if (day !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)))) {
      throw new Error(`"${day}" is not a date. Use YYYY-MM-DD.`);
    }
  }
  if (from && to && from > to) throw new Error("from must not be later than to.");

  const labels = questionLabels(form);
  const groupId = groupBy === undefined ? undefined : findQuestion(labels, groupBy);
  const dayOf = (r: Response) => {
    const time = Date.parse(submittedAt(r));
    return Number.isNaN(time) ? "" : format.format(time);
  };
  const responses = ((page.responses ?? []) as Response[]).filter((r) => {
    const day = dayOf(r);
    return (!from || day >= from) && (!to || (day !== "" && day <= to));
  });

  const summarize = (list: Response[]) =>
    summarizeResponses(form, { responses: list as unknown as ResponsesPage["responses"] }, 0);

  const describe = (list: Response[]) =>
    summarize(list).questions.map((q) => {
      const isNps = q.scale?.low === 0 && q.scale.high === 10 && q.answered > 0;
      const share = (low: number, high: number) =>
        (q.counts ?? [])
          .filter(({ value }) => Number(value) >= low && Number(value) <= high)
          .reduce((sum, { count }) => sum + count, 0);
      const top = [...(q.counts ?? [])].sort((a, b) => b.count - a.count)[0];
      return {
        question: q.question,
        type: q.type,
        answered: q.answered,
        skippedPercent: percentOf(q.skipped, list.length),
        ...(q.average === undefined ? {} : { average: q.average, outOf: q.scale?.high }),
        ...(isNps
          ? {
              netPromoterScore: Math.round(((share(9, 10) - share(0, 6)) / q.answered) * 100),
              promoters: share(9, 10),
              passives: share(7, 8),
              detractors: share(0, 6),
            }
          : {}),
        ...(q.average === undefined && top && top.count > 0
          ? { topAnswer: top.value, topAnswerPercent: top.percent }
          : {}),
      };
    });

  const days = new Map<string, number>();
  for (const r of responses) {
    const day = dayOf(r);
    if (day) days.set(day, (days.get(day) ?? 0) + 1);
  }
  const perDay = [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, count]) => ({ day, count }));
  const busiest = [...perDay].sort((a, b) => b.count - a.count)[0];

  const groups = new Map<string, Response[]>();
  if (groupId) {
    for (const r of responses) {
      const values = valuesOf(r.answers?.[groupId]);
      // Someone who ticked several checkboxes belongs to several groups.
      for (const value of values.length > 0 ? new Set(values) : ["(no answer)"]) {
        groups.set(value, [...(groups.get(value) ?? []), r]);
      }
    }
  }
  const ranked = [...groups].sort((a, b) => b[1].length - a[1].length);
  const questions = describe(responses);

  return {
    title: (form.info as { title?: string } | undefined)?.title,
    totalResponses: responses.length,
    timeZone,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(busiest ? { firstDay: perDay[0].day, lastDay: perDay.at(-1)!.day, busiestDay: busiest } : {}),
    responsesPerDay: perDay.slice(-MAX_DAYS),
    ...(perDay.length > MAX_DAYS ? { earlierDaysNotShown: perDay.length - MAX_DAYS } : {}),
    mostSkipped: questions
      .filter((q) => q.skippedPercent > 0)
      .sort((a, b) => b.skippedPercent - a.skippedPercent)
      .slice(0, 3)
      .map(({ question, skippedPercent }) => ({ question, skippedPercent })),
    questions,
    ...(groupId
      ? {
          groupedBy: groupBy,
          groups: ranked.slice(0, MAX_GROUPS).map(([group, list]) => ({
            group,
            responses: list.length,
            percent: percentOf(list.length, responses.length),
            questions: describe(list).filter((q) => q.question !== groupBy),
          })),
          ...(ranked.length > MAX_GROUPS ? { smallerGroupsNotShown: ranked.length - MAX_GROUPS } : {}),
        }
      : {}),
  };
}
