import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzeResponses, gradeQuiz } from "../insights.js";

const choice = (questionId: string, title: string, options: string[], grading?: object) => ({
  title,
  questionItem: {
    question: {
      questionId,
      grading,
      choiceQuestion: { type: "RADIO", options: options.map((value) => ({ value })) },
    },
  },
});
const written = (questionId: string, title: string, grading?: object) => ({
  title,
  questionItem: { question: { questionId, grading, textQuestion: {} } },
});
const text = (value: string, grade?: object) => ({ textAnswers: { answers: [{ value }] }, ...(grade ? { grade } : {}) });
const key = (points: number, ...answers: string[]) => ({
  pointValue: points,
  correctAnswers: { answers: answers.map((value) => ({ value })) },
});

describe("gradeQuiz", () => {
  const quiz = {
    info: { title: "Planets" },
    settings: { quizSettings: { isQuiz: true } },
    items: [
      written("n", "Your name"),
      choice("a", "Largest planet?", ["Jupiter", "Mars", "Venus"], key(2, "Jupiter")),
      choice("b", "Red planet?", ["Jupiter", "Mars"], key(2, "Mars")),
      written("e", "Why is Pluto not a planet?", { pointValue: 6 }),
    ],
  };
  const right = { score: 2, correct: true };
  // Google leaves out zero scores and `false`, so a wrong answer arrives with an empty grade.
  const responses = [
    { responseId: "1", respondentEmail: "a@example.com", totalScore: 10,
      answers: { n: text("Mona"), a: text("Jupiter", right), b: text("Mars", right), e: text("Orbit", { score: 6 }) } },
    { responseId: "2", totalScore: 2,
      answers: { n: text("Omar"), a: text("Mars", {}), b: text("Mars", right), e: text("Size") } },
    { responseId: "3", answers: { n: text("Sara"), a: text("Mars", {}), b: text("Jupiter", {}) } },
  ];

  it("ranks people and never fails someone whose answers are still ungraded", () => {
    const result = gradeQuiz(quiz, { responses }, { nameQuestion: "Your name" });
    assert.equal(result.maxScore, 10);
    assert.deepEqual(
      result.people.map((p) => [p.name, p.score, p.percent, p.result, p.needsReview]),
      [
        ["Mona", 10, 100, "pass", undefined],
        ["Omar", 2, 20, "undecided", ["Why is Pluto not a planet?"]],
        ["Sara", 0, 0, "fail", undefined],
      ]
    );
    assert.deepEqual(
      [result.passed, result.undecided, result.failed, result.averageScore, result.medianScore],
      [1, 1, 1, 4, 2]
    );
  });
  it("shows how each question went", () => {
    const { questions, hardestQuestions } = gradeQuiz(quiz, { responses });
    const [largest, red, pluto] = questions;
    assert.deepEqual(
      [largest!.correct, largest!.correctPercent, largest!.commonWrongAnswers],
      [1, 33.3, [{ answer: "Mars", count: 2 }]]
    );
    assert.deepEqual([red!.correct, red!.correctPercent], [2, 66.7]);
    assert.deepEqual([pluto!.needsReview, pluto!.unanswered, pluto!.correct], [1, 1, 1]);
    assert.equal(hardestQuestions![0], "Largest planet?");
  });
  it("does not call a question hard before its answers are marked", () => {
    // Omar's answer waits for review; without Mona, nobody's answer has been marked.
    const { questions, hardestQuestions } = gradeQuiz(quiz, { responses: responses.slice(1) });
    assert.equal(questions[2]!.needsReview, 1);
    assert.ok(!hardestQuestions!.includes("Why is Pluto not a planet?"));
  });
  it("limits the list, and copes with no responses", () => {
    const short = gradeQuiz(quiz, { responses }, { maxPeople: 1 });
    assert.deepEqual([short.people.length, short.morePeopleNotShown, short.totalResponses], [1, 2, 3]);
    assert.equal(gradeQuiz(quiz, {}).totalResponses, 0);
  });
  it("explains what it cannot grade", () => {
    assert.throws(() => gradeQuiz({ items: quiz.items }, {}), /not a quiz/);
    assert.throws(() => gradeQuiz({ ...quiz, items: [quiz.items[0]] }, {}), /nothing to grade/);
    assert.throws(() => gradeQuiz(quiz, {}, { nameQuestion: "Name" }), /No question is titled/);
  });
});

describe("analyzeResponses", () => {
  const form = {
    info: { title: "Cafe" },
    items: [
      choice("c", "City", ["Cairo", "Giza"]),
      { title: "Recommend?", questionItem: { question: { questionId: "r", scaleQuestion: { low: 0, high: 10 } } } },
      written("t", "Comments"),
    ],
  };
  const reply = (time: string, city: string | undefined, score: string) => ({
    lastSubmittedTime: time,
    respondentEmail: "person@example.com",
    answers: { ...(city ? { c: text(city) } : {}), r: text(score), ...(score === "10" ? { t: text("Great") } : {}) },
  });
  const responses = [
    reply("2026-12-01T10:00:00Z", "Cairo", "10"),
    reply("2026-12-01T23:30:00Z", "Cairo", "9"),
    reply("2026-12-02T10:00:00Z", "Giza", "3"),
    reply("2026-12-05T10:00:00Z", undefined, "7"),
  ];

  it("finds trends, drop-off and the Net Promoter Score", () => {
    const result = analyzeResponses(form, { responses });
    assert.deepEqual(result.busiestDay, { day: "2026-12-01", count: 2 });
    assert.deepEqual([result.firstDay, result.lastDay], ["2026-12-01", "2026-12-05"]);
    assert.deepEqual(result.mostSkipped[0], { question: "Comments", skippedPercent: 75 });
    const nps = result.questions[1]!;
    assert.deepEqual(
      [nps.netPromoterScore, nps.promoters, nps.passives, nps.detractors, nps.average],
      [25, 2, 1, 1, 7.25]
    );
    assert.ok(!JSON.stringify(result).includes("person@example.com"));
  });
  it("counts days in the chosen time zone and keeps only the chosen days", () => {
    const cairo = analyzeResponses(form, { responses }, { timeZone: "Africa/Cairo", from: "2026-12-02", to: "2026-12-02" });
    assert.equal(cairo.totalResponses, 2);
    assert.equal(analyzeResponses(form, { responses }, { to: "2026-12-01" }).totalResponses, 2);
  });
  it("compares groups, largest first", () => {
    const { groups } = analyzeResponses(form, { responses }, { groupBy: "City" });
    assert.deepEqual(
      groups!.map((g) => [g.group, g.responses, g.percent, g.questions[0]!.average]),
      [["Cairo", 2, 50, 9.5], ["Giza", 1, 25, 3], ["(no answer)", 1, 25, 7]]
    );
    assert.ok(groups!.every((g) => g.questions.every((q) => q.question !== "City")));
  });
  it("rejects bad input and copes with no responses", () => {
    assert.throws(() => analyzeResponses(form, {}, { timeZone: "Mars/Base" }), /not a time zone/);
    assert.throws(() => analyzeResponses(form, {}, { from: "yesterday" }), /not a date/);
    assert.throws(() => analyzeResponses(form, {}, { from: "2026-12-05", to: "2026-12-01" }), /later/);
    assert.throws(() => analyzeResponses(form, {}, { groupBy: "Town" }), /No question is titled/);
    assert.deepEqual(analyzeResponses(form, {}).responsesPerDay, []);
  });
});
