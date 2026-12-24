import { getGoogleForm, updateGoogleForm } from "./formsClient.js";
import { Section, buildGoTo, buildImage, buildVideo } from "./questions.js";

export interface ItemChange {
  /** Item ID, or the item's exact title. */
  item: string;
  action: "update" | "move" | "delete";
  /** 1 is the first place in the form. */
  position?: number;
  title?: string;
  description?: string;
  required?: boolean;
  options?: string[];
  addOther?: boolean;
  shuffleOptions?: boolean;
  goTo?: string[];
  imageUrl?: string;
  videoUrl?: string;
  points?: number;
  correctAnswers?: string[];
}

type Option = { value?: string; isOther?: boolean; [key: string]: unknown };
interface Question {
  required?: boolean;
  choiceQuestion?: { type?: string; options?: Option[]; shuffle?: boolean };
  grading?: { pointValue?: number; [key: string]: unknown };
}
interface Holder {
  question?: Question;
  image?: unknown;
}
interface Item {
  itemId?: string;
  title?: string;
  description?: string;
  questionItem?: Holder;
  questionGroupItem?: Holder;
  imageItem?: Holder;
  videoItem?: { video?: unknown };
  pageBreakItem?: object;
}
const PICTURE_HOLDERS = ["questionItem", "questionGroupItem", "imageItem"] as const;

function find(items: Item[], wanted: string): number {
  const byId = items.findIndex((item) => item.itemId === wanted);
  if (byId >= 0) return byId;
  const matches = items.flatMap((item, i) => (item.title === wanted ? [i] : []));
  if (matches.length === 1) return matches[0];
  throw new Error(
    matches.length === 0
      ? `Nothing in the form has the ID or title "${wanted}".`
      : `${matches.length} items are titled "${wanted}". Use the item ID from get_google_form.`
  );
}

/** Builds the smallest update: only the named fields change, and answers are kept. */
function updateRequest(item: Item, index: number, change: ItemChange, sections: Section[]) {
  const fail = (reason: string) => new Error(`"${change.item}": ${reason}`);
  const next: Item = {};
  const mask: string[] = [];
  const question = item.questionItem?.question;
  const patch: Question = {};
  const questionField = <K extends keyof Question>(name: K, value: Question[K]) => {
    patch[name] = value;
    mask.push(`questionItem.question.${name}`);
  };

  if (change.title !== undefined) {
    next.title = change.title;
    mask.push("title");
  }
  if (change.description !== undefined) {
    next.description = change.description;
    mask.push("description");
  }
  if (change.required !== undefined) {
    if (!question) throw fail("required works only with single questions, not grids or content.");
    questionField("required", change.required);
  }

  const choiceChanged = [change.options, change.addOther, change.shuffleOptions, change.goTo].some(
    (value) => value !== undefined
  );
  let options = question?.choiceQuestion?.options ?? [];
  if (choiceChanged) {
    const choice = question?.choiceQuestion;
    if (!choice) throw fail("options, addOther, shuffleOptions and goTo need a choice question.");
    if ((change.addOther && choice.type === "DROP_DOWN") || (change.goTo && choice.type === "CHECKBOX")) {
      throw fail("dropdowns cannot have addOther, and checkboxes cannot have goTo.");
    }
    const other = options.filter((o) => o.isOther);
    const old = options.filter((o) => !o.isOther);
    // Options that stay keep their picture and the section they lead to.
    let kept = change.options?.map((value) => old.find((o) => o.value === value) ?? { value }) ?? old;
    if (change.goTo) {
      if (change.goTo.length !== kept.length) throw fail("goTo needs one entry for each option.");
      kept = kept.map(({ value, image }, i) => ({
        value,
        ...(image ? { image } : {}),
        ...buildGoTo(change.goTo![i], sections),
      }));
    }
    options = [...kept, ...(change.addOther === undefined ? other : change.addOther ? [{ isOther: true }] : [])];
    questionField("choiceQuestion", {
      type: choice.type,
      options,
      shuffle: change.shuffleOptions ?? choice.shuffle ?? false,
    });
  }

  if (change.points !== undefined || change.correctAnswers !== undefined) {
    if (!question) throw fail("points and correctAnswers need a single question.");
    const unknown =
      question.choiceQuestion && change.correctAnswers?.find((a) => !options.some((o) => o.value === a));
    if (unknown) throw fail(`the correct answer "${unknown}" is not one of its options.`);
    const grading = question.grading ?? {};
    questionField("grading", {
      ...grading,
      pointValue: change.points ?? grading.pointValue ?? 1,
      ...(change.correctAnswers
        ? { correctAnswers: { answers: change.correctAnswers.map((value) => ({ value })) } }
        : {}),
    });
  }
  if (Object.keys(patch).length > 0) next.questionItem = { question: patch };

  if (change.imageUrl !== undefined) {
    const kind = PICTURE_HOLDERS.find((name) => name in item);
    if (!kind) throw fail("this item cannot hold a picture.");
    if (!change.imageUrl && kind === "imageItem") throw fail("to remove an image item, use action delete.");
    // In the mask but without a value means: remove the picture.
    next[kind] = { ...next[kind], ...(change.imageUrl ? { image: buildImage(change.imageUrl) } : {}) };
    mask.push(`${kind}.image`);
  }
  if (change.videoUrl !== undefined) {
    if (!item.videoItem) throw fail("videoUrl works only with a video item.");
    next.videoItem = { video: buildVideo(change.videoUrl) };
    mask.push("videoItem.video");
  }
  if (mask.length === 0) throw fail("nothing to change. Give at least one new value.");
  return { updateItem: { item: next, location: { index }, updateMask: mask.join(",") } };
}

/** Applies every change in one call: either all of them succeed or none do. */
export async function editFormItems(accessToken: string, formId: string, changes: ItemChange[]) {
  const form = await getGoogleForm(accessToken, formId);
  const items = [...((form.items as Item[] | undefined) ?? [])];
  const sections = items.filter((item) => "pageBreakItem" in item) as Section[];
  const requests: Record<string, unknown>[] = [];

  const quiz = (form.settings as { quizSettings?: { isQuiz?: boolean } } | undefined)?.quizSettings?.isQuiz === true;
  if (!quiz && changes.some((c) => c.points !== undefined || c.correctAnswers !== undefined)) {
    requests.push({
      updateSettings: { settings: { quizSettings: { isQuiz: true } }, updateMask: "quizSettings.isQuiz" },
    });
  }

  for (const change of changes) {
    const index = find(items, change.item);
    if (change.action === "delete") {
      requests.push({ deleteItem: { location: { index } } });
      items.splice(index, 1);
    } else if (change.action === "move") {
      const to = (change.position ?? 0) - 1;
      if (to < 0 || to >= items.length) throw new Error(`move needs a position from 1 to ${items.length}.`);
      requests.push({ moveItem: { originalLocation: { index }, newLocation: { index: to } } });
      items.splice(to, 0, ...items.splice(index, 1));
    } else {
      requests.push(updateRequest(items[index], index, change, sections));
    }
  }
  return updateGoogleForm(accessToken, formId, requests);
}
