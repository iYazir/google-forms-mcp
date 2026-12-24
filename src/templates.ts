import type { CreateFormInput } from "./formsClient.js";
import type { QuestionInput } from "./questions.js";
import { TRANSLATIONS } from "./templateLanguages.js";

export const TEMPLATE_NAMES = ["beta_testers", "event_rsvp", "feedback_survey", "intake_form"] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];
export const TEMPLATE_LANGUAGES = ["en", "ar", "fr", "es", "de"] as const;
export type TemplateLanguage = (typeof TEMPLATE_LANGUAGES)[number];

export interface TemplateInput {
  template: TemplateName;
  language?: TemplateLanguage;
  /** The app, event, product or organisation. */
  subject: string;
  title?: string;
  description?: string;
  publish?: boolean;
}

type Template = Pick<CreateFormInput, "title" | "description" | "questions" | "emailCollection">;

const text = (title: string, required = false): QuestionInput => ({ title, type: "short_text", required });
const long = (title: string, required = false): QuestionInput => ({ title, type: "paragraph", required });
const pick = (
  type: "multiple_choice" | "checkbox" | "dropdown",
  title: string,
  options: string[],
  required = true
): QuestionInput => ({ title, type, options, required });
const scale = (
  title: string,
  scaleLow: 0 | 1,
  scaleHigh: number,
  scaleLowLabel: string,
  scaleHighLabel: string
): QuestionInput => ({
  title,
  type: "scale",
  scaleLow,
  scaleHigh,
  scaleLowLabel,
  scaleHighLabel,
  required: true,
});

// responder_input makes Google ask for an email address and check its format.
const TEMPLATES: Record<TemplateName, Record<"en" | "ar", (subject: string) => Template>> = {
  beta_testers: {
    en: (s) => ({
      title: `Join the ${s} beta`,
      description: `Thank you for your interest in testing ${s}. Enter the email address you use with your app store. By submitting, you agree to be added to the tester list and to be contacted about the test.`,
      emailCollection: "responder_input",
      questions: [
        text("Device model", true),
        pick("dropdown", "Operating system", ["Android", "iOS", "Windows", "macOS", "Linux"]),
        pick("multiple_choice", "How often can you test?", ["Daily", "A few times a week", "Once a week"]),
        long("What do you hope to use it for?"),
      ],
    }),
    ar: (s) => ({
      title: `الانضمام إلى تجربة ${s}`,
      description: `شكراً لاهتمامك بتجربة ${s}. أدخل البريد الإلكتروني المستخدم في متجر التطبيقات لديك. بإرسال النموذج، فإنك توافق على إضافتك إلى قائمة المختبرين والتواصل معك بخصوص التجربة.`,
      emailCollection: "responder_input",
      questions: [
        text("طراز الجهاز", true),
        pick("dropdown", "نظام التشغيل", ["Android", "iOS", "Windows", "macOS", "Linux"]),
        pick("multiple_choice", "كم مرة يمكنك التجربة؟", ["يومياً", "عدة مرات في الأسبوع", "مرة في الأسبوع"]),
        long("فيمَ تود استخدامه؟"),
      ],
    }),
  },
  event_rsvp: {
    en: (s) => ({
      title: `RSVP: ${s}`,
      description: `Please let us know whether you can join us for ${s}.`,
      emailCollection: "responder_input",
      questions: [
        text("Full name", true),
        pick("multiple_choice", "Will you attend?", ["Yes", "No", "Maybe"]),
        pick("dropdown", "How many guests will you bring?", ["0", "1", "2", "3", "4 or more"], false),
        long("Dietary or accessibility needs"),
      ],
    }),
    ar: (s) => ({
      title: `تأكيد الحضور: ${s}`,
      description: `نرجو إبلاغنا بإمكانية حضورك: ${s}.`,
      emailCollection: "responder_input",
      questions: [
        text("الاسم الكامل", true),
        pick("multiple_choice", "هل ستحضر؟", ["نعم", "لا", "ربما"]),
        pick("dropdown", "كم عدد المرافقين معك؟", ["0", "1", "2", "3", "4 أو أكثر"], false),
        long("متطلبات غذائية أو احتياجات خاصة بسهولة الوصول"),
      ],
    }),
  },
  feedback_survey: {
    en: (s) => ({
      title: `Feedback: ${s}`,
      description: `Tell us what you think of ${s}. It takes about two minutes.`,
      emailCollection: "none",
      questions: [
        scale("Overall, how satisfied are you?", 1, 5, "Not satisfied", "Very satisfied"),
        scale("How likely are you to recommend it to someone?", 0, 10, "Not likely", "Very likely"),
        long("What do you like most?"),
        long("What should we improve?"),
      ],
    }),
    ar: (s) => ({
      title: `استبيان الرأي: ${s}`,
      description: `شاركنا رأيك: ${s}. يستغرق الاستبيان دقيقتين تقريباً.`,
      emailCollection: "none",
      questions: [
        scale("ما مدى رضاك بشكل عام؟", 1, 5, "غير راضٍ", "راضٍ جداً"),
        scale("ما مدى احتمال أن توصي به لغيرك؟", 0, 10, "غير محتمل", "محتمل جداً"),
        long("ما أكثر ما أعجبك؟"),
        long("ما الذي ينبغي تحسينه؟"),
      ],
    }),
  },
  intake_form: {
    en: (s) => ({
      title: `New request: ${s}`,
      description: `Share a few details and ${s} will get back to you.`,
      emailCollection: "responder_input",
      questions: [
        text("Full name", true),
        text("Phone number"),
        long("How can we help?", true),
        pick("multiple_choice", "How soon do you need this?", ["This week", "This month", "No rush"]),
        pick("checkbox", "How may we contact you?", ["Email", "Phone call", "Text message"]),
      ],
    }),
    ar: (s) => ({
      title: `طلب جديد: ${s}`,
      description: `شاركنا بعض التفاصيل وسيتواصل معك فريق ${s}.`,
      emailCollection: "responder_input",
      questions: [
        text("الاسم الكامل", true),
        text("رقم الهاتف"),
        long("كيف يمكننا مساعدتك؟", true),
        pick("multiple_choice", "متى تحتاج إلى ذلك؟", ["هذا الأسبوع", "هذا الشهر", "لا يوجد استعجال"]),
        pick("checkbox", "كيف يمكننا التواصل معك؟", ["البريد الإلكتروني", "مكالمة هاتفية", "رسالة نصية"]),
      ],
    }),
  },
};

/** Keeps a name such as "LensScan (Beta)" in order inside a right-to-left sentence. */
const isolate = (value: string) => `\u2068${value}\u2069`;

function buildTemplate(name: TemplateName, language: TemplateLanguage, subject: string): Template {
  if (language === "en" || language === "ar") return TEMPLATES[name][language](subject);
  // Question types and rules come from the English version, so every language matches it.
  const base = TEMPLATES[name].en(subject);
  const { title, description, questions } = TRANSLATIONS[language][name](subject);
  return {
    ...base,
    title,
    description,
    questions: base.questions.map((question, i) => ({ ...question, ...questions[i] })),
  };
}

export function templateToForm(input: TemplateInput): CreateFormInput {
  const language = input.language ?? "en";
  const build = (subject: string) => buildTemplate(input.template, language, subject);
  const form = build(language === "ar" ? isolate(input.subject) : input.subject);
  return {
    ...form,
    title: input.title ?? form.title,
    description: input.description ?? form.description,
    // The Drive file name stays free of invisible direction marks.
    documentTitle: input.title ?? build(input.subject).title,
    publish: input.publish,
  };
}
