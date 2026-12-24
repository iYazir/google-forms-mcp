import type { ValidationInput } from "./questions.js";

/** Settings that only Apps Script can change, and the FormApp method for each. */
const SCRIPT_SETTINGS = {
  confirmationMessage: "setConfirmationMessage",
  limitOneResponse: "setLimitOneResponsePerUser",
  progressBar: "setProgressBar",
  shuffleQuestions: "setShuffleQuestions",
  allowResponseEdits: "setAllowResponseEdits",
  showRespondAgain: "setShowLinkToRespondAgain",
  showResultsSummary: "setPublishingSummary",
  closedMessage: "setCustomClosedFormMessage",
} as const;

/**
 * Google's Forms API cannot set answer validation, the confirmation message or the
 * one-response limit. Google Apps Script can, so for these the server returns a
 * script that the form's owner runs once. It never needs extra permissions here.
 */
export interface OwnerOptions {
  confirmationMessage?: string;
  limitOneResponse?: boolean;
  progressBar?: boolean;
  shuffleQuestions?: boolean;
  allowResponseEdits?: boolean;
  showRespondAgain?: boolean;
  showResultsSummary?: boolean;
  closedMessage?: string;
  /** Send every response to a new Google Sheet as well. */
  linkSpreadsheet?: boolean;
}

export interface OwnerSettings extends OwnerOptions {
  validations?: QuestionValidation[];
}

export interface QuestionValidation {
  /** Position in the form, used when several questions share a title. */
  index: number;
  title: string;
  paragraph: boolean;
  validation: ValidationInput;
}

export interface OwnerStep {
  status: "not_applied_yet";
  settings: string[];
  reason: string;
  instructions: string[];
  script: string;
}

type Rule = { method: string; args: Array<string | number>; helpText?: string };

/** Translates a rule into the Apps Script validation builder call that applies it. */
export function buildValidationRule({ title, paragraph, validation: v }: QuestionValidation): Rule {
  const fail = (reason: string) => new Error(`Question "${title}": ${reason}`);
  const rule = (method: string, ...args: Array<string | number>): Rule => ({
    method,
    args,
    ...(v.errorText ? { helpText: v.errorText } : {}),
  });

  switch (v.type) {
    case "email":
      // Paragraph questions have no built-in email or URL rule in Google Forms.
      return paragraph
        ? rule("requireTextMatchesPattern", "\\s*[^@\\s]+@[^@\\s]+\\.[^@\\s]+\\s*")
        : rule("requireTextIsEmail");
    case "url":
      return paragraph
        ? rule("requireTextMatchesPattern", "\\s*https?://[^\\s]+\\s*")
        : rule("requireTextIsUrl");
    case "number_range":
      if (paragraph) throw fail("number_range works only with short_text questions.");
      if (v.min === undefined && v.max === undefined) {
        throw fail("number_range needs min, max, or both.");
      }
      if (v.min !== undefined && v.max !== undefined) {
        if (v.min > v.max) throw fail("min must not be greater than max.");
        return rule("requireNumberBetween", v.min, v.max);
      }
      return v.min !== undefined
        ? rule("requireNumberGreaterThanOrEqualTo", v.min)
        : rule("requireNumberLessThanOrEqualTo", v.max!);
    case "min_length":
    case "max_length":
      if (v.length === undefined) throw fail(`${v.type} needs length.`);
      return rule(
        v.type === "min_length"
          ? "requireTextLengthGreaterThanOrEqualTo"
          : "requireTextLengthLessThanOrEqualTo",
        v.length
      );
    case "regex":
      if (!v.regex) throw fail("regex needs the regex field.");
      return rule("requireTextMatchesPattern", v.regex);
  }
}

// Fixed code: everything that varies is data in SETTINGS, written as JSON.
const SCRIPT_BODY = `
function applyFormSettings() {
  const form = FormApp.openById(SETTINGS.formId);
  SETTINGS.calls.forEach(function (call) { form[call.method](call.value); });
  if (SETTINGS.linkSpreadsheet) {
    const sheet = SpreadsheetApp.create(form.getTitle() + ' (Responses)');
    form.setDestination(FormApp.DestinationType.SPREADSHEET, sheet.getId());
    console.log('Responses go to: ' + sheet.getUrl());
  }
  const items = form.getItems();
  SETTINGS.rules.forEach(function (rule) {
    const type = rule.paragraph ? FormApp.ItemType.PARAGRAPH_TEXT : FormApp.ItemType.TEXT;
    const matches = function (item) { return item && item.getTitle() === rule.title && item.getType() === type; };
    const item = matches(items[rule.index]) ? items[rule.index] : items.filter(matches)[0];
    if (!item) throw new Error('Question not found: ' + rule.title);
    const question = rule.paragraph ? item.asParagraphTextItem() : item.asTextItem();
    let builder = rule.paragraph ? FormApp.createParagraphTextValidation() : FormApp.createTextValidation();
    builder = builder[rule.method].apply(builder, rule.args);
    if (rule.helpText) builder = builder.setHelpText(rule.helpText);
    question.setValidation(builder.build());
  });
  console.log('Done. The settings are now active.');
}
`;

/** Returns undefined when nothing needs the script. Throws on an invalid rule. */
export function buildOwnerStep(formId: string, input: OwnerSettings): OwnerStep | undefined {
  const validations = input.validations ?? [];
  const chosen = (Object.keys(SCRIPT_SETTINGS) as Array<keyof typeof SCRIPT_SETTINGS>).filter(
    (name) => input[name] !== undefined
  );
  const settings = [
    ...chosen,
    ...(input.linkSpreadsheet ? ["linkSpreadsheet"] : []),
    ...validations.map((v) => `validation: ${v.title}`),
  ];
  if (settings.length === 0) return undefined;

  const data = {
    formId,
    calls: chosen.map((name) => ({ method: SCRIPT_SETTINGS[name], value: input[name] })),
    linkSpreadsheet: input.linkSpreadsheet ?? false,
    rules: validations.map((v) => ({
      index: v.index,
      title: v.title,
      paragraph: v.paragraph,
      ...buildValidationRule(v),
    })),
  };
  return {
    status: "not_applied_yet",
    settings,
    reason:
      "Google's Forms API cannot change these settings, so they are not active yet. The form's owner can apply them by running this script once.",
    instructions: [
      "Open https://script.google.com/create while signed in as the form's owner.",
      "Replace the sample code with the script, then click Run.",
      "Allow access when Google asks. The settings are active when the log says Done.",
    ],
    script: `const SETTINGS = ${JSON.stringify(data, null, 2)};\n${SCRIPT_BODY}`,
  };
}
