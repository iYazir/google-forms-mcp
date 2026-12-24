import type { TemplateName } from "./templates.js";

/** Text for one question. The question type and rules come from the English template. */
interface QuestionText {
  title: string;
  options?: string[];
  scaleLowLabel?: string;
  scaleHighLabel?: string;
}
export interface TemplateText {
  title: string;
  description: string;
  questions: QuestionText[];
}

const SYSTEMS = ["Android", "iOS", "Windows", "macOS", "Linux"];

export const TRANSLATIONS: Record<
  "fr" | "es" | "de",
  Record<TemplateName, (subject: string) => TemplateText>
> = {
  fr: {
    beta_testers: (s) => ({
      title: `Rejoindre la bêta de ${s}`,
      description: `Merci de votre intérêt pour le test de ${s}. Indiquez l'adresse e-mail que vous utilisez avec votre boutique d'applications. En envoyant ce formulaire, vous acceptez d'être ajouté à la liste des testeurs et d'être contacté au sujet du test.`,
      questions: [
        { title: "Modèle de l'appareil" },
        { title: "Système d'exploitation", options: SYSTEMS },
        {
          title: "À quelle fréquence pouvez-vous tester ?",
          options: ["Tous les jours", "Quelques fois par semaine", "Une fois par semaine"],
        },
        { title: "Pour quoi souhaitez-vous l'utiliser ?" },
      ],
    }),
    event_rsvp: (s) => ({
      title: `Confirmation de présence : ${s}`,
      description: `Merci de nous indiquer si vous pouvez participer : ${s}.`,
      questions: [
        { title: "Nom complet" },
        { title: "Serez-vous présent ?", options: ["Oui", "Non", "Peut-être"] },
        { title: "Combien de personnes vous accompagneront ?", options: ["0", "1", "2", "3", "4 ou plus"] },
        { title: "Besoins alimentaires ou d'accessibilité" },
      ],
    }),
    feedback_survey: (s) => ({
      title: `Votre avis : ${s}`,
      description: `Dites-nous ce que vous pensez de ${s}. Cela prend environ deux minutes.`,
      questions: [
        {
          title: "Dans l'ensemble, êtes-vous satisfait ?",
          scaleLowLabel: "Pas satisfait",
          scaleHighLabel: "Très satisfait",
        },
        {
          title: "Quelle est la probabilité que vous le recommandiez à quelqu'un ?",
          scaleLowLabel: "Peu probable",
          scaleHighLabel: "Très probable",
        },
        { title: "Qu'est-ce qui vous plaît le plus ?" },
        { title: "Que devrions-nous améliorer ?" },
      ],
    }),
    intake_form: (s) => ({
      title: `Nouvelle demande : ${s}`,
      description: `Donnez-nous quelques détails et ${s} vous répondra.`,
      questions: [
        { title: "Nom complet" },
        { title: "Numéro de téléphone" },
        { title: "Comment pouvons-nous vous aider ?" },
        { title: "Pour quand en avez-vous besoin ?", options: ["Cette semaine", "Ce mois-ci", "Rien ne presse"] },
        { title: "Comment pouvons-nous vous contacter ?", options: ["E-mail", "Appel téléphonique", "SMS"] },
      ],
    }),
  },
  es: {
    beta_testers: (s) => ({
      title: `Únete a la beta de ${s}`,
      description: `Gracias por tu interés en probar ${s}. Escribe el correo electrónico que usas en tu tienda de aplicaciones. Al enviar el formulario, aceptas que te añadamos a la lista de testers y que te contactemos sobre la prueba.`,
      questions: [
        { title: "Modelo del dispositivo" },
        { title: "Sistema operativo", options: SYSTEMS },
        {
          title: "¿Con qué frecuencia puedes hacer pruebas?",
          options: ["Todos los días", "Varias veces por semana", "Una vez por semana"],
        },
        { title: "¿Para qué te gustaría usarla?" },
      ],
    }),
    event_rsvp: (s) => ({
      title: `Confirmación de asistencia: ${s}`,
      description: `Indícanos si podrás acompañarnos: ${s}.`,
      questions: [
        { title: "Nombre completo" },
        { title: "¿Asistirás?", options: ["Sí", "No", "Quizás"] },
        { title: "¿Cuántas personas te acompañarán?", options: ["0", "1", "2", "3", "4 o más"] },
        { title: "Necesidades alimentarias o de accesibilidad" },
      ],
    }),
    feedback_survey: (s) => ({
      title: `Tu opinión: ${s}`,
      description: `Cuéntanos qué te parece ${s}. Te llevará unos dos minutos.`,
      questions: [
        {
          title: "En general, ¿qué tan satisfecho estás?",
          scaleLowLabel: "Nada satisfecho",
          scaleHighLabel: "Muy satisfecho",
        },
        {
          title: "¿Qué probabilidad hay de que lo recomiendes a alguien?",
          scaleLowLabel: "Poco probable",
          scaleHighLabel: "Muy probable",
        },
        { title: "¿Qué es lo que más te gusta?" },
        { title: "¿Qué deberíamos mejorar?" },
      ],
    }),
    intake_form: (s) => ({
      title: `Nueva solicitud: ${s}`,
      description: `Danos algunos detalles y ${s} te responderá.`,
      questions: [
        { title: "Nombre completo" },
        { title: "Número de teléfono" },
        { title: "¿Cómo podemos ayudarte?" },
        { title: "¿Para cuándo lo necesitas?", options: ["Esta semana", "Este mes", "Sin prisa"] },
        {
          title: "¿Cómo podemos contactarte?",
          options: ["Correo electrónico", "Llamada telefónica", "Mensaje de texto"],
        },
      ],
    }),
  },
  de: {
    beta_testers: (s) => ({
      title: `Beta-Test: ${s}`,
      description: `Vielen Dank für Ihr Interesse, ${s} zu testen. Geben Sie die E-Mail-Adresse an, die Sie in Ihrem App-Store verwenden. Mit dem Absenden stimmen Sie zu, in die Testerliste aufgenommen und zum Test kontaktiert zu werden.`,
      questions: [
        { title: "Gerätemodell" },
        { title: "Betriebssystem", options: SYSTEMS },
        {
          title: "Wie oft können Sie testen?",
          options: ["Täglich", "Mehrmals pro Woche", "Einmal pro Woche"],
        },
        { title: "Wofür möchten Sie die App nutzen?" },
      ],
    }),
    event_rsvp: (s) => ({
      title: `Zu- oder Absage: ${s}`,
      description: `Bitte teilen Sie uns mit, ob Sie dabei sein können: ${s}.`,
      questions: [
        { title: "Vollständiger Name" },
        { title: "Nehmen Sie teil?", options: ["Ja", "Nein", "Vielleicht"] },
        { title: "Wie viele Gäste bringen Sie mit?", options: ["0", "1", "2", "3", "4 oder mehr"] },
        { title: "Ernährungsbedürfnisse oder Anforderungen an die Barrierefreiheit" },
      ],
    }),
    feedback_survey: (s) => ({
      title: `Ihr Feedback: ${s}`,
      description: `Sagen Sie uns, was Sie von ${s} halten. Es dauert etwa zwei Minuten.`,
      questions: [
        {
          title: "Wie zufrieden sind Sie insgesamt?",
          scaleLowLabel: "Nicht zufrieden",
          scaleHighLabel: "Sehr zufrieden",
        },
        {
          title: "Wie wahrscheinlich ist es, dass Sie es weiterempfehlen?",
          scaleLowLabel: "Unwahrscheinlich",
          scaleHighLabel: "Sehr wahrscheinlich",
        },
        { title: "Was gefällt Ihnen am besten?" },
        { title: "Was sollten wir verbessern?" },
      ],
    }),
    intake_form: (s) => ({
      title: `Neue Anfrage: ${s}`,
      description: `Nennen Sie uns ein paar Einzelheiten, und ${s} meldet sich bei Ihnen.`,
      questions: [
        { title: "Vollständiger Name" },
        { title: "Telefonnummer" },
        { title: "Wie können wir Ihnen helfen?" },
        { title: "Bis wann brauchen Sie es?", options: ["Diese Woche", "Diesen Monat", "Keine Eile"] },
        { title: "Wie dürfen wir Sie kontaktieren?", options: ["E-Mail", "Anruf", "SMS"] },
      ],
    }),
  },
};
