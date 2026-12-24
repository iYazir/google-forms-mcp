import { questionLabels } from "./formsClient.js";

/** Ready-to-use links for sending a form to people. Nothing is sent from here. */
export function buildShareLinks(
  form: Record<string, unknown>,
  prefill: Array<{ question: string; answer: string }> = []
) {
  const responderUri = form.responderUri as string;
  const link = new URL(responderUri);
  if (prefill.length > 0) {
    const ids = new Map([...questionLabels(form)].map(([id, label]) => [label, id]));
    link.searchParams.set("usp", "pp_url");
    for (const { question, answer } of prefill) {
      const id = ids.get(question);
      if (!id) throw new Error(`No question is titled "${question}".`);
      // Google's links use the same question ID, written as a decimal number.
      link.searchParams.append(`entry.${BigInt(`0x${id}`)}`, answer);
    }
  }
  const url = link.toString();
  const title = String((form.info as { title?: string } | undefined)?.title ?? "Google Form");
  const text = encodeURIComponent(`${title}\n${url}`);
  const embed = new URL(url);
  embed.searchParams.set("embedded", "true");
  return {
    link: url,
    whatsapp: `https://wa.me/?text=${text}`,
    telegram: `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(title)}`,
    email: `mailto:?subject=${encodeURIComponent(title)}&body=${text}`,
    embedHtml: `<iframe src="${embed.toString().replace(/&/g, "&amp;")}" width="640" height="800" title="Google Form"></iframe>`,
  };
}
