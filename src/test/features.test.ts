import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import vm from "node:vm";
import { createGoogleForm, editGoogleForm } from "../formsClient.js";
import { buildOwnerStep, buildValidationRule } from "../ownerScript.js";
import { QuestionInput, ValidationInput, buildQuestionItem } from "../questions.js";
import { summarizeResponses } from "../summary.js";
import { TEMPLATE_LANGUAGES, TEMPLATE_NAMES, templateToForm } from "../templates.js";

function mockApi(form: object = {}) {
  const calls: Array<{ url: string; body: any }> = [];
  mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json({ formId: "F", ...form });
  });
  return calls;
}
afterEach(() => mock.restoreAll());

const rule = (validation: ValidationInput, paragraph = false) => {
  const { method, args } = buildValidationRule({ index: 0, title: "Q", paragraph, validation });
  return [method, ...args];
};

describe("question validation", () => {
  it("maps every rule to its Apps Script call", () => {
    assert.deepEqual(rule({ type: "email" }), ["requireTextIsEmail"]);
    assert.deepEqual(rule({ type: "url" }), ["requireTextIsUrl"]);
    assert.deepEqual(rule({ type: "number_range", min: 0, max: 9 }), ["requireNumberBetween", 0, 9]);
    assert.deepEqual(rule({ type: "number_range", min: 18 }), ["requireNumberGreaterThanOrEqualTo", 18]);
    assert.deepEqual(rule({ type: "number_range", max: 0 }), ["requireNumberLessThanOrEqualTo", 0]);
    assert.deepEqual(rule({ type: "min_length", length: 5 }), ["requireTextLengthGreaterThanOrEqualTo", 5]);
    assert.deepEqual(rule({ type: "max_length", length: 5 }, true), ["requireTextLengthLessThanOrEqualTo", 5]);
    assert.deepEqual(rule({ type: "regex", regex: "\\d+" }), ["requireTextMatchesPattern", "\\d+"]);
  });
  it("uses patterns where paragraphs have no built-in rule", () => {
    const [, email] = rule({ type: "email" }, true);
    assert.match("a@b.co", new RegExp(`^(?:${email})$`));
    assert.doesNotMatch("a b", new RegExp(`^(?:${email})$`));
    const [, url] = rule({ type: "url" }, true);
    assert.match("https://a.example/x", new RegExp(`^(?:${url})$`));
  });
  it("rejects incomplete or impossible rules", () => {
    assert.throws(() => rule({ type: "number_range" }), /min, max/);
    assert.throws(() => rule({ type: "number_range", min: 2, max: 1 }), /greater/);
    assert.throws(() => rule({ type: "number_range", min: 1 }, true), /short_text/);
    assert.throws(() => rule({ type: "min_length" }), /length/);
    assert.throws(() => rule({ type: "regex" }), /regex/);
  });

  it("returns a script that applies the settings to the right questions", () => {
    const title = `بريدك "Gmail"'); throw 1; //`;
    const step = buildOwnerStep("FORM", {
      confirmationMessage: "شكراً!\u2028`${x}`",
      limitOneResponse: true,
      validations: [
        // The position is out of date here, so the title has to find it.
        { index: 0, title, paragraph: false, validation: { type: "email", errorText: "خطأ" } },
        { index: 2, title: "Same", paragraph: true, validation: { type: "max_length", length: 9 } },
      ],
    })!;
    assert.equal(step.status, "not_applied_yet");
    assert.equal(step.settings.length, 4);

    const applied: unknown[] = [];
    const builder = (kind: string) => {
      const steps: unknown[] = [kind];
      const proxy: any = new Proxy({}, {
        get: (_t, name) => (...args: unknown[]) => {
          if (name === "build") return steps;
          steps.push([name, ...args]);
          return proxy;
        },
      });
      return proxy;
    };
    const item = (name: string, type: string, id: string) => {
      const typed = { setValidation: (v: unknown) => applied.push([id, v]) };
      return { getTitle: () => name, getType: () => type, asTextItem: () => typed, asParagraphTextItem: () => typed };
    };
    const FormApp = {
      ItemType: { TEXT: "T", PARAGRAPH_TEXT: "P" },
      openById: (id: string) => ({
        setConfirmationMessage: (m: string) => applied.push([id, "message", m]),
        setLimitOneResponsePerUser: (on: boolean) => applied.push([id, "limit", on]),
        getItems: () => [item("Same", "P", "first"), item(title, "T", "email"), item("Same", "P", "third")],
      }),
      createTextValidation: () => builder("text"),
      createParagraphTextValidation: () => builder("paragraph"),
    };
    vm.runInNewContext(`${step.script}\napplyFormSettings();`, { FormApp, console: { log() {} } });
    assert.equal(
      JSON.stringify(applied),
      JSON.stringify([
        ["FORM", "message", "شكراً!\u2028`${x}`"],
        ["FORM", "limit", true],
        ["email", ["text", ["requireTextIsEmail"], ["setHelpText", "خطأ"]]],
        ["third", ["paragraph", ["requireTextLengthLessThanOrEqualTo", 9]]],
      ])
    );
  });
});

describe("form settings and quizzes", () => {
  const q: QuestionInput = { title: "Q", type: "short_text" };

  it("sends supported settings and reports the rest as not applied", async () => {
    const calls = mockApi();
    const result = await createGoogleForm("t", {
      title: "T",
      emailCollection: "responder_input",
      confirmationMessage: "Thanks",
      questions: [{ ...q, validation: { type: "url" } }],
    });
    assert.deepEqual(calls[1]!.body.requests[0].updateSettings, {
      settings: { emailCollectionType: "RESPONDER_INPUT" },
      updateMask: "emailCollectionType",
    });
    assert.ok(!JSON.stringify(calls).includes("Thanks"));
    assert.deepEqual(result.ownerStep!.settings, ["confirmationMessage", "validation: Q"]);
    assert.match(result.ownerStep!.script, /"formId": "F"/);
  });
  it("adds no owner step to an ordinary form", async () => {
    mockApi();
    assert.ok(!("ownerStep" in (await createGoogleForm("t", { title: "T", questions: [q] }))));
  });
  it("creates nothing when a rule is invalid", async () => {
    const calls = mockApi();
    const bad: QuestionInput[] = [
      { ...q, validation: { type: "regex" } },
      { title: "Q", type: "date", validation: { type: "email" } },
      { title: "Q", type: "dropdown", options: ["A"], correctAnswers: ["B"] },
      { ...q, feedbackCorrect: "Yes" },
      { title: "Q", type: "scale", correctAnswers: ["1"] },
    ];
    for (const question of bad) {
      await assert.rejects(createGoogleForm("t", { title: "T", questions: [question] }));
    }
    await assert.rejects(
      createGoogleForm("t", { title: "T", isQuiz: false, questions: [{ ...q, points: 1 }] }),
      /isQuiz/
    );
    assert.equal(calls.length, 0);
  });
  it("builds grading and turns quiz mode on before adding questions", async () => {
    const graded: QuestionInput = {
      title: "Capital?",
      type: "multiple_choice",
      options: ["Riyadh", "Jeddah"],
      correctAnswers: ["Riyadh"],
      points: 2,
      feedbackCorrect: "Right",
      feedbackIncorrect: "Wrong",
    };
    assert.deepEqual((buildQuestionItem(graded).questionItem as any).question.grading, {
      pointValue: 2,
      correctAnswers: { answers: [{ value: "Riyadh" }] },
      whenRight: { text: "Right" },
      whenWrong: { text: "Wrong" },
    });
    const calls = mockApi();
    await createGoogleForm("t", { title: "T", questions: [graded] });
    const [first, second] = calls[1]!.body.requests;
    assert.equal(first.updateSettings.settings.quizSettings.isQuiz, true);
    assert.ok(second.createItem);
  });
});

describe("editGoogleForm", () => {
  const form = {
    items: [
      { title: "Intro", textItem: {} },
      { title: "Bio", questionItem: { question: { textQuestion: { paragraph: true } } } },
    ],
  };

  it("sends version 1.0 calls unchanged", async () => {
    const calls = mockApi();
    const requests = [{ deleteItem: { location: { index: 0 } } }];
    const result = await editGoogleForm("t", "F", { requests });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.body, { includeFormInResponse: true, requests });
    assert.ok(!("ownerStep" in result));
  });
  it("adds questions at the end, after raw changes, in one call", async () => {
    const calls = mockApi(form);
    await editGoogleForm("t", "F", {
      requests: [{ deleteItem: { location: { index: 0 } } }],
      emailCollection: "verified",
      addQuestions: [{ title: "A", type: "date" }, { title: "B", type: "time" }],
    });
    const { requests } = calls[1]!.body;
    assert.deepEqual(requests.map((r: object) => Object.keys(r)[0]), [
      "deleteItem",
      "updateSettings",
      "createItem",
      "createItem",
    ]);
    assert.deepEqual(requests.slice(2).map((r: any) => r.createItem.location.index), [1, 2]);
  });
  it("prepares rules for existing questions without changing the form", async () => {
    const calls = mockApi(form);
    const validation: ValidationInput = { type: "min_length", length: 20 };
    const result = await editGoogleForm("t", "F", { validations: [{ questionTitle: "Bio", validation }] });
    assert.equal(calls.length, 1);
    assert.match(result.ownerStep!.script, /"index": 1,\s+"title": "Bio",\s+"paragraph": true/);
    await assert.rejects(
      editGoogleForm("t", "F", { validations: [{ questionTitle: "Intro", validation }] }),
      /No short_text/
    );
  });
  it("refuses an empty change", async () => {
    mockApi();
    await assert.rejects(editGoogleForm("t", "F", {}), /Nothing to change/);
  });
});

describe("summarizeResponses", () => {
  const ask = (questionId: string, title: string, kind: object) => ({
    title,
    questionItem: { question: { questionId, ...kind } },
  });
  const form = {
    info: { title: "استبيان" },
    items: [
      ask("c", "الحضور", {
        choiceQuestion: { type: "RADIO", options: [{ value: "نعم" }, { value: "لا" }, { isOther: true }] },
      }),
      ask("k", "Topics", { choiceQuestion: { type: "CHECKBOX", options: [{ value: "A" }, { value: "B" }] } }),
      ask("s", "Rating", { scaleQuestion: { low: 1, high: 3, highLabel: "Good" } }),
      ask("t", "Comments", { textQuestion: { paragraph: true } }),
      {
        title: "Grid",
        questionGroupItem: {
          grid: { columns: { type: "RADIO", options: [{ value: "X" }, { value: "Y" }] } },
          questions: [{ questionId: "g", rowQuestion: { title: "Row 1" } }],
        },
      },
    ],
  };
  const reply = (answers: Record<string, string[]>, totalScore?: number) => ({
    totalScore,
    respondentEmail: "person@example.com",
    answers: Object.fromEntries(
      Object.entries(answers).map(([id, values]) => [
        id,
        { textAnswers: { answers: values.map((value) => ({ value })) } },
      ])
    ),
  });
  const responses = [
    reply({ c: ["نعم"], k: ["A", "B"], s: ["3"], t: ["جيد"], g: ["X"] }, 4),
    reply({ c: ["نعم"], k: ["A"], s: ["2"], t: ["Fine"] }, 1),
    reply({ c: ["ربما"] }),
  ];

  it("counts, averages and lists answers under question titles", () => {
    const summary = summarizeResponses(form, { responses });
    assert.equal(summary.title, "استبيان");
    assert.equal(summary.totalResponses, 3);
    assert.equal(summary.averageScore, 2.5);
    const [choice, checkbox, scale, comments, grid] = summary.questions;
    assert.deepEqual(choice, {
      question: "الحضور",
      type: "multiple_choice",
      answered: 3,
      skipped: 0,
      counts: [
        { value: "نعم", count: 2, percent: 66.7 },
        { value: "لا", count: 0, percent: 0 },
      ],
      otherAnswers: ["ربما"],
    });
    assert.deepEqual(checkbox!.counts, [
      { value: "A", count: 2, percent: 100 },
      { value: "B", count: 1, percent: 50 },
    ]);
    assert.equal(checkbox!.skipped, 1);
    assert.equal(scale!.average, 2.5);
    assert.deepEqual(scale!.counts!.map((c) => c.count), [0, 1, 1]);
    assert.deepEqual(comments!.textAnswers, ["جيد", "Fine"]);
    assert.equal(grid!.question, "Grid [Row 1]");
    assert.equal(grid!.counts![0]!.count, 1);
    assert.ok(!JSON.stringify(summary).includes("person@example.com"));
  });
  it("limits written answers and handles no responses", () => {
    const comments = summarizeResponses(form, { responses }, 1).questions[3]!;
    assert.deepEqual([comments.textAnswers, comments.moreAnswersNotShown], [["جيد"], 1]);
    const empty = summarizeResponses(form, {});
    assert.equal(empty.totalResponses, 0);
    assert.equal(empty.questions[0]!.counts![0]!.percent, 0);
    assert.ok(!("average" in empty.questions[2]!));
  });
});

describe("templates", () => {
  for (const template of TEMPLATE_NAMES) {
    it(`builds ${template} in the same shape in every language`, () => {
      const en = templateToForm({ template, subject: "LensScan" });
      const ar = templateToForm({ template, language: "ar", subject: "LensScan" });
      for (const form of [en, ar]) form.questions.forEach(buildQuestionItem);
      const shape = (form: typeof en) =>
        form.questions.map((q) => [q.type, q.required, q.options?.length, q.scaleLow, q.scaleHigh]);
      assert.deepEqual(shape(ar), shape(en));
      for (const language of TEMPLATE_LANGUAGES) {
        const form = templateToForm({ template, language, subject: "LensScan" });
        form.questions.forEach(buildQuestionItem);
        assert.deepEqual(shape(form), shape(en), language);
        assert.equal(form.emailCollection, en.emailCollection);
        if (language === "en") continue;
        // Nothing is left in English, except names of systems and numbers.
        assert.notEqual(form.title, en.title);
        form.questions.forEach((q, i) => assert.notEqual(q.title, en.questions[i]!.title, language));
        form.questions.forEach((q, i) => {
          if (q.type === "scale") assert.notEqual(q.scaleLowLabel, en.questions[i]!.scaleLowLabel);
        });
      }
      for (const { title } of ar.questions) assert.match(title, /\p{Script=Arabic}/u);
      // The Latin name is isolated in right-to-left text, but not in the file name.
      assert.ok(ar.title.includes("\u2068LensScan\u2069"));
      assert.ok(!/[\u2066-\u2069]/.test(ar.documentTitle! + en.title));
    });
  }
  it("accepts a custom title and description", () => {
    const form = templateToForm({ template: "event_rsvp", subject: "X", title: "T", description: "D", publish: false });
    assert.deepEqual([form.title, form.documentTitle, form.description, form.publish], ["T", "T", "D", false]);
  });
});
