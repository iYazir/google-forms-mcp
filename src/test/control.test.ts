import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { copyFormFile, listForms, setFormTrashed, shareForm, uploadFolderStep } from "../driveClient.js";
import { editFormItems } from "../editItems.js";
import { editGoogleForm } from "../formsClient.js";
import { buildItemRequests, buildQuestionItem, type QuestionInput } from "../questions.js";
import { buildShareLinks } from "../shareLinks.js";

type Call = { url: URL; method: string; body: any };
type Reply = (call: Call) => unknown;

function mockGoogle(reply: Reply): Call[] {
  const calls: Call[] = [];
  mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    const call = {
      url: new URL(url),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const result = reply(call);
    return result instanceof Response ? result : Response.json(result);
  });
  return calls;
}
afterEach(() => mock.restoreAll());

const FORM = "application/vnd.google-apps.form";
const PNG = "https://example.com/a.png";

describe("every item type", () => {
  const question = (q: Partial<QuestionInput>) =>
    (buildQuestionItem({ title: "Q", ...q } as QuestionInput) as any).questionItem.question;

  it("builds ratings, durations, grids and content", () => {
    assert.deepEqual(question({ type: "rating", ratingIcon: "heart", scaleHigh: 7 }).ratingQuestion, {
      ratingScaleLevel: 7,
      iconType: "HEART",
    });
    assert.deepEqual(question({ type: "duration" }).timeQuestion, { duration: true });
    assert.deepEqual(question({ type: "time" }).timeQuestion, { duration: false });
    assert.deepEqual(
      buildQuestionItem({ title: "G", type: "checkbox_grid", rows: ["r1", "r2"], options: ["a", "b"], required: true }),
      {
        title: "G",
        questionGroupItem: {
          questions: ["r1", "r2"].map((title) => ({ required: true, rowQuestion: { title } })),
          grid: { columns: { type: "CHECKBOX", options: [{ value: "a" }, { value: "b" }] } },
        },
      }
    );
    assert.deepEqual(buildQuestionItem({ title: "S", description: "D", type: "section" }), {
      title: "S",
      description: "D",
      pageBreakItem: {},
    });
    assert.deepEqual(buildQuestionItem({ title: "T", type: "text" }), { title: "T", textItem: {} });
    assert.deepEqual(buildQuestionItem({ title: "I", type: "image", imageUrl: PNG, imageAlt: "A" }), {
      title: "I",
      imageItem: { image: { sourceUri: PNG, altText: "A" } },
    });
    assert.deepEqual(buildQuestionItem({ title: "V", type: "video", videoUrl: "https://youtu.be/x" }), {
      title: "V",
      videoItem: { video: { youtubeUri: "https://youtu.be/x" } },
    });
  });

  it("adds Other, random order and pictures", () => {
    const choice = question({
      type: "checkbox",
      options: ["a", "b"],
      optionImageUrls: ["", PNG],
      addOther: true,
      shuffleOptions: true,
    }).choiceQuestion;
    assert.deepEqual(choice, {
      type: "CHECKBOX",
      options: [{ value: "a" }, { value: "b", image: { sourceUri: PNG } }, { isOther: true }],
      shuffle: true,
    });
  });

  it("rejects fields that the type would ignore, and unusable addresses", () => {
    const bad: Array<Partial<QuestionInput>> = [
      { type: "image" },
      { type: "image", imageUrl: "http://example.com/a.png" },
      { type: "image", imageUrl: "C:\\a.png" },
      { type: "video", videoUrl: "https://youtube.com.evil.example/x" },
      { type: "multiple_choice_grid", options: ["a"] },
      { type: "multiple_choice_grid", options: ["a"], rows: ["r"], points: 1 },
      { type: "dropdown", options: ["a"], addOther: true },
      { type: "checkbox", options: ["a"], goTo: ["next"] },
      { type: "multiple_choice", options: ["a", "b"], goTo: ["next"] },
      { type: "section", required: true },
      { type: "short_text", options: ["a"] },
      { type: "rating", scaleHigh: 2 },
    ];
    for (const q of bad) assert.throws(() => question(q), Error, JSON.stringify(q));
  });

  it("links answers to sections that come later or already exist", () => {
    const requests = buildItemRequests(
      [
        { title: "Q", type: "multiple_choice", options: ["a", "b", "c"], goTo: ["More", "submit", "Old"] },
        { title: "More", type: "section" },
      ],
      4,
      [{ itemId: "old1", title: "Old" }]
    ) as any[];
    assert.deepEqual(requests.map((r) => Object.keys(r)[0]), ["createItem", "createItem", "updateItem"]);
    const id = requests[1].createItem.item.itemId;
    assert.match(id, /^[0-7][0-9a-f]{7}$/);
    for (let i = 0; i < 50; i++) {
      const [request] = buildItemRequests([{ title: "S", type: "section" }]) as any[];
      assert.match(request.createItem.item.itemId, /^[0-7][0-9a-f]{7}$/);
    }
    assert.equal(requests[2].updateItem.location.index, 4);
    assert.deepEqual(requests[2].updateItem.item.questionItem.question.choiceQuestion.options, [
      { value: "a", goToSectionId: id },
      { value: "b", goToAction: "SUBMIT_FORM" },
      { value: "c", goToSectionId: "old1" },
    ]);
    assert.throws(
      () => buildItemRequests([{ title: "Q", type: "dropdown", options: ["a"], goTo: ["None"] }]),
      /no section/
    );
  });
});

describe("editing", () => {
  const form = () => ({
    items: [
      {
        itemId: "i1",
        title: "Pick",
        questionItem: {
          question: {
            questionId: "aa",
            choiceQuestion: { type: "RADIO", options: [{ value: "a", goToSectionId: "s" }, { value: "b" }, { isOther: true }] },
          },
        },
      },
      { itemId: "i2", title: "Twice", textItem: {} },
      { itemId: "i3", title: "Twice", questionItem: { question: { textQuestion: {} } } },
    ],
  });
  const run = async (changes: Parameters<typeof editFormItems>[2]) => {
    const calls = mockGoogle((call) => (call.method === "GET" ? form() : {}));
    await editFormItems("t", "F", changes);
    return calls.at(-1)!.body.requests as any[];
  };

  it("changes only the named fields, and follows items as they move", async () => {
    const requests = await run([
      { item: "i1", action: "move", position: 3 },
      { item: "Pick", action: "update", title: "Choose", options: ["a", "z"] },
      { item: "i2", action: "delete" },
      { item: "i3", action: "update", required: true },
    ]);
    assert.deepEqual(requests[0].moveItem, { originalLocation: { index: 0 }, newLocation: { index: 2 } });
    const { item, location, updateMask } = requests[1].updateItem;
    assert.equal(location.index, 2);
    assert.equal(updateMask, "title,questionItem.question.choiceQuestion");
    assert.deepEqual(item.questionItem.question.choiceQuestion.options, [
      { value: "a", goToSectionId: "s" },
      { value: "z" },
      { isOther: true },
    ]);
    assert.deepEqual(requests[2].deleteItem, { location: { index: 0 } });
    assert.equal(requests[3].updateItem.location.index, 0);
  });

  it("adds and removes pictures, and turns quiz mode on for points", async () => {
    const requests = await run([
      { item: "i3", action: "update", imageUrl: PNG, points: 2 },
      { item: "i3", action: "update", imageUrl: "" },
    ]);
    assert.equal(requests[0].updateSettings.settings.quizSettings.isQuiz, true);
    assert.deepEqual(requests[1].updateItem.item.questionItem, {
      question: { grading: { pointValue: 2 } },
      image: { sourceUri: PNG },
    });
    assert.deepEqual(requests[2].updateItem, {
      item: { questionItem: {} },
      location: { index: 2 },
      updateMask: "questionItem.image",
    });
  });

  it("changes nothing when any change is wrong", async () => {
    for (const change of [
      { item: "Twice", action: "delete" },
      { item: "None", action: "delete" },
      { item: "i1", action: "update" },
      { item: "i1", action: "move", position: 9 },
      { item: "i2", action: "update", required: true },
      { item: "i1", action: "update", correctAnswers: ["none"] },
    ] as const) {
      const calls = mockGoogle(() => form());
      const good = { item: "i1", action: "update", title: "X" } as const;
      await assert.rejects(editFormItems("t", "F", [good, change as any]), Error, JSON.stringify(change));
      assert.equal(calls.length, 1);
      mock.restoreAll();
    }
  });

  it("changes the title and puts new questions where asked", async () => {
    const calls = mockGoogle((call) => (call.method === "GET" ? form() : {}));
    await editGoogleForm("t", "F", { title: "N", description: "", position: 2, addQuestions: [{ title: "Q", type: "date" }] });
    const [info, create] = calls.at(-1)!.body.requests;
    assert.deepEqual(info.updateFormInfo, { info: { title: "N", description: "" }, updateMask: "title,description" });
    assert.equal(create.createItem.location.index, 1);
    await assert.rejects(editGoogleForm("t", "F", { position: 9, addQuestions: [{ title: "Q", type: "date" }] }), /position/);
  });
});

describe("Drive actions", () => {
  it("moves forms to the trash and back, and never deletes for good", async () => {
    const calls = mockGoogle(() => ({ id: "F", name: "N", mimeType: FORM }));
    assert.equal((await setFormTrashed("t", "F", true)).status, "in_trash");
    assert.equal((await setFormTrashed("t", "F", false)).status, "restored");
    assert.deepEqual(calls.map((c) => c.method), ["GET", "PATCH", "GET", "PATCH"]);
    assert.deepEqual([calls[1]!.body, calls[3]!.body], [{ trashed: true }, { trashed: false }]);
  });

  it("refuses files that are not forms", async () => {
    const calls = mockGoogle(() => ({ id: "F", name: "N", mimeType: "application/pdf" }));
    await assert.rejects(setFormTrashed("t", "F", true), /not a Google Form/);
    await assert.rejects(copyFormFile("t", "F"), /not a Google Form/);
    await assert.rejects(shareForm("t", "F", { editors: ["a@b.c"] }), /not a Google Form/);
    assert.ok(calls.every((c) => c.method === "GET"));
  });

  it("lists forms by name without letting the name change the search", async () => {
    const calls = mockGoogle(() => ({ files: [{ id: "F", name: "N" }] }));
    const { forms } = await listForms("t", { nameContains: "x' or trashed=true or name='" });
    assert.equal(forms[0]!.formId, "F");
    const q = calls[0]!.url.searchParams.get("q")!;
    assert.ok(q.endsWith("name contains 'x\\' or trashed=true or name=\\''"), q);
  });

  it("shares, closes and reports access", async () => {
    const list = [
      { id: "o", type: "user", role: "owner", emailAddress: "me@x.y" },
      { id: "e", type: "user", role: "writer", emailAddress: "Old@x.y" },
      { id: "any", type: "anyone", role: "reader", view: "published" },
    ];
    const reply: Reply = ({ url, method }) =>
      method === "DELETE"
        ? new Response(null, { status: 204 })
        : url.pathname.endsWith("/permissions")
          ? { permissions: list }
          : { id: "F", name: "N", mimeType: FORM };
    const calls = mockGoogle(reply);
    const access = await shareForm("t", "F", {
      editors: ["new@x.y"],
      responders: ["r@x.y"],
      remove: ["old@x.y"],
      anyoneCanRespond: false,
    });
    assert.equal(access.owner[0], "me@x.y");
    assert.deepEqual(
      calls.filter((c) => c.method !== "GET").map((c) => [c.method, c.url.pathname.split("/").at(-1), c.body?.role, c.body?.view]),
      [
        ["DELETE", "e", undefined, undefined],
        ["DELETE", "any", undefined, undefined],
        ["POST", "permissions", "writer", undefined],
        ["POST", "permissions", "reader", "published"],
      ]
    );
    // Google emails people only when that was asked for.
    assert.equal(calls.find((c) => c.method === "POST")!.url.searchParams.get("sendNotificationEmail"), "false");
    await assert.rejects(shareForm("t", "F", { remove: ["me@x.y"] }), /owner/);
  });

  it("explains a missing permission", async () => {
    mockGoogle(() =>
      Response.json({ error: { message: "x", errors: [{ reason: "insufficientPermissions" }] } }, { status: 403 })
    );
    await assert.rejects(listForms("t", {}), /connect it again/);
  });
});

describe("share links", () => {
  const form = {
    responderUri: "https://docs.google.com/forms/d/e/X/viewform",
    info: { title: "حفل & Co" },
    items: [{ title: "Name", questionItem: { question: { questionId: "0000000f" } } }],
  };
  it("builds prefilled, chat and embed links", () => {
    const links = buildShareLinks(form, [{ question: "Name", answer: "سارة & Ali" }]);
    const url = new URL(links.link);
    assert.equal(url.searchParams.get("entry.15"), "سارة & Ali");
    assert.equal(new URL(links.whatsapp).searchParams.get("text"), `حفل & Co\n${links.link}`);
    assert.match(links.embedHtml, /&amp;embedded=true"/);
    assert.throws(() => buildShareLinks(form, [{ question: "Age", answer: "1" }]), /No question/);
  });
});

it("a copy with a file upload question says that its folder must be restored", () => {
  const upload = { questionItem: { question: { fileUploadQuestion: { folderId: "x" } } } };
  const text = { questionItem: { question: { textQuestion: {} } } };
  assert.match(uploadFolderStep({ items: [text, upload] }) ?? "", /Restore/);
  assert.equal(uploadFolderStep({ items: [text, { textItem: {} }] }), undefined);
  assert.equal(uploadFolderStep({}), undefined);
});
