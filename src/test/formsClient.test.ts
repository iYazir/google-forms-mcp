import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  QuestionInput,
  buildQuestionItem,
  createGoogleForm,
  formatResponsesReadable,
  listAllGoogleFormResponses,
  questionLabels,
  responsesToCsv,
} from "../formsClient.js";

const question = (q: QuestionInput) =>
  (buildQuestionItem(q).questionItem as { question: Record<string, unknown> }).question;

describe("buildQuestionItem", () => {
  const cases: Array<[QuestionInput, Record<string, unknown>]> = [
    [{ title: "Q", type: "short_text" }, { textQuestion: { paragraph: false } }],
    [{ title: "Q", type: "paragraph" }, { textQuestion: { paragraph: true } }],
    ...(
      [
        ["multiple_choice", "RADIO"],
        ["checkbox", "CHECKBOX"],
        ["dropdown", "DROP_DOWN"],
      ] as const
    ).map(([type, apiType]): [QuestionInput, Record<string, unknown>] => [
      { title: "Q", type, options: ["A", "B"] },
      { choiceQuestion: { type: apiType, options: [{ value: "A" }, { value: "B" }] } },
    ]),
    [
      { title: "Q", type: "scale", scaleLow: 0, scaleHigh: 10, scaleLowLabel: "Bad", scaleHighLabel: "Good" },
      { scaleQuestion: { low: 0, high: 10, lowLabel: "Bad", highLabel: "Good" } },
    ],
    [{ title: "Q", type: "date" }, { dateQuestion: { includeYear: true, includeTime: false } }],
    [{ title: "Q", type: "time" }, { timeQuestion: { duration: false } }],
  ];
  for (const [input, expected] of cases) {
    it(`builds ${input.type}`, () => {
      assert.deepEqual(question(input), { required: false, ...expected });
    });
  }

  it("carries title, description and required", () => {
    const item = buildQuestionItem({ title: "T", description: "D", type: "date", required: true });
    assert.equal(item.title, "T");
    assert.equal(item.description, "D");
    assert.equal(question({ title: "T", type: "date", required: true }).required, true);
  });
  it("uses a 1 to 5 scale by default", () => {
    assert.deepEqual(question({ title: "Q", type: "scale" }).scaleQuestion, { low: 1, high: 5 });
  });
  it("rejects choice questions without options and out-of-range scales", () => {
    for (const type of ["multiple_choice", "checkbox", "dropdown"] as const) {
      assert.throws(() => buildQuestionItem({ title: "Q", type }), /at least one option/);
    }
    assert.throws(() => buildQuestionItem({ title: "Q", type: "scale", scaleLow: 3 }), /scaleLow/);
    assert.throws(() => buildQuestionItem({ title: "Q", type: "scale", scaleHigh: 11 }), /scaleHigh/);
  });
});

const form = {
  items: [
    { title: "الاسم", questionItem: { question: { questionId: "q1" } } },
    { title: "Colours", questionItem: { question: { questionId: "q2" } } },
    { title: "Colours", questionItem: { question: { questionId: "q3" } } },
    {
      title: "Rate",
      questionGroupItem: { questions: [{ questionId: "q4", rowQuestion: { title: "Speed" } }] },
    },
    { title: "CV", questionItem: { question: { questionId: "q5" } } },
    { title: "Section header", textItem: {} },
  ],
};
const answer = (...values: string[]) => ({ textAnswers: { answers: values.map((value) => ({ value })) } });

describe("formatResponsesReadable and responsesToCsv", () => {
  it("maps IDs to titles, keeping duplicates, grids, uploads and unknown IDs", () => {
    const [row] = formatResponsesReadable(form, {
      responses: [
        {
          responseId: "r1",
          createTime: "2026-01-01T00:00:00Z",
          answers: {
            q1: answer("ياسر"),
            q2: answer("Red", "Blue"),
            q3: answer("Green"),
            q4: answer("5"),
            q5: { fileUploadAnswers: { answers: [{ fileId: "f", fileName: "cv.pdf" }] } },
            gone: answer("x"),
          },
        },
      ],
    });
    assert.deepEqual(row, {
      responseId: "r1",
      submittedAt: "2026-01-01T00:00:00Z",
      respondentEmail: null,
      answers: {
        "الاسم": "ياسر",
        Colours: "Red, Blue",
        "Colours (2)": "Green",
        "Rate [Speed]": "5",
        CV: "cv.pdf",
        gone: "x",
      },
    });
  });

  it("produces valid CSV in form order, including unanswered questions", () => {
    const rows = formatResponsesReadable(form, {
      responses: [
        {
          responseId: "r1",
          lastSubmittedTime: "t",
          respondentEmail: "a@example.com",
          answers: { q2: answer('say "hi", ok\nbye') },
        },
      ],
    });
    assert.equal(
      responsesToCsv(rows, questionLabels(form).values()),
      "responseId,submittedAt,respondentEmail,الاسم,Colours,Colours (2),Rate [Speed],CV\r\n" +
        'r1,t,a@example.com,,"say ""hi"", ok\nbye",,,'
    );
  });

  it("neutralises spreadsheet formulas but keeps numbers", () => {
    const cell = (value: string) =>
      responsesToCsv([
        { responseId: "r", submittedAt: "t", respondentEmail: "", answers: { Q: value } },
      ]).split("\r\n")[1]!.slice("r,t,,".length);
    assert.equal(cell("=1+1"), "'=1+1");
    assert.equal(cell("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(cell("+cmd|x"), "'+cmd|x");
    assert.equal(cell("-5"), "-5");
    assert.equal(cell("+966 50 123 4567"), "+966 50 123 4567");
  });

  it("handles a form with no responses", () => {
    assert.deepEqual(formatResponsesReadable(form, {}), []);
    assert.equal(responsesToCsv([]), "responseId,submittedAt,respondentEmail");
  });
});

describe("Forms API calls", () => {
  afterEach(() => mock.restoreAll());

  function mockApi(reply: (url: string, body: any) => [number, unknown]) {
    const calls: Array<{ url: string; body: any }> = [];
    mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      const [status, json] = reply(url, body);
      return Response.json(json, { status });
    });
    return calls;
  }

  it("creates, fills and publishes a form", async () => {
    const calls = mockApi((url) =>
      url.endsWith("/forms") ? [200, { formId: "F", responderUri: "https://r" }] : [200, {}]
    );
    const result = await createGoogleForm("t", {
      title: "T",
      questions: [{ title: "Q", type: "short_text" }],
    });
    assert.equal(result.published, true);
    assert.equal(result.responderUri, "https://r");
    assert.match(calls[2]!.url, /\/forms\/F:setPublishSettings$/);
    assert.deepEqual(calls[2]!.body.publishSettings.publishState, {
      isPublished: true,
      isAcceptingResponses: true,
    });
  });

  it("creates nothing when a question is invalid", async () => {
    const calls = mockApi(() => [200, { formId: "F" }]);
    await assert.rejects(
      createGoogleForm("t", { title: "T", questions: [{ title: "Q", type: "dropdown" }] })
    );
    assert.equal(calls.length, 0);
  });

  it("unpublishes explicitly, before adding content, when publish is false", async () => {
    const calls = mockApi(() => [200, { formId: "F" }]);
    const result = await createGoogleForm("t", {
      title: "T",
      publish: false,
      questions: [{ title: "Q", type: "short_text" }],
    });
    assert.equal(result.published, false);
    assert.deepEqual(
      calls.map((call) => call.url.split("/v1/forms")[1]),
      ["", "/F:setPublishSettings", "/F:batchUpdate"]
    );
    assert.deepEqual(calls[1]!.body.publishSettings.publishState, {
      isPublished: false,
      isAcceptingResponses: false,
    });
  });

  it("adds no questions and warns when a form cannot be unpublished", async () => {
    const calls = mockApi((url) =>
      url.endsWith(":setPublishSettings")
        ? [403, { error: { message: "no" } }]
        : [200, { formId: "F" }]
    );
    const result = await createGoogleForm("t", {
      title: "T",
      publish: false,
      questions: [{ title: "Q", type: "short_text" }],
    });
    assert.equal(result.formId, "F");
    assert.match(result.warning!, /may be public/);
    assert.ok(!calls.some((call) => call.url.endsWith(":batchUpdate")));
  });

  it("returns the form ID when publishing fails", async () => {
    mockApi((url) =>
      url.endsWith(":setPublishSettings")
        ? [403, { error: { message: "no" } }]
        : [200, { formId: "F" }]
    );
    const result = await createGoogleForm("t", {
      title: "T",
      questions: [{ title: "Q", type: "time" }],
    });
    assert.equal(result.formId, "F");
    assert.equal(result.published, false);
    assert.match(result.warning!, /not published/);
  });

  it("follows every page of responses", async () => {
    mockApi((url) =>
      url.includes("pageToken=next")
        ? [200, { responses: [{ responseId: "2" }] }]
        : [200, { responses: [{ responseId: "1" }], nextPageToken: "next" }]
    );
    const { responses } = await listAllGoogleFormResponses("t", "F");
    assert.deepEqual(responses!.map((r) => r.responseId), ["1", "2"]);
  });
});
