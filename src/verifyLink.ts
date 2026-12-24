import { LinkShortener, isGoogleFormUrl } from "./shortLinks.js";

const TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 5;
const MAX_BYTES = 3_000_000;

export interface LinkCheck {
  ok: boolean;
  inputUrl: string;
  finalUrl: string;
  statusCode: number;
  formTitle?: string;
  isPublic: boolean;
  acceptingResponses: boolean;
  problem?: string;
}

/**
 * Opens a form link signed out, as a respondent would. Every hop is checked against
 * the Google Forms allowlist before it is requested, so the server cannot be used to
 * reach other addresses.
 */
export async function verifyFormLink(inputUrl: string, shortener?: LinkShortener): Promise<LinkCheck> {
  let url = inputUrl;
  const own = await shortener?.resolveOwn(inputUrl);
  const result = (check: Omit<LinkCheck, "inputUrl" | "finalUrl">): LinkCheck => ({
    ...check,
    inputUrl,
    finalUrl: url,
  });
  const failed = (statusCode: number, problem: string) =>
    result({ ok: false, statusCode, isPublic: false, acceptingResponses: false, problem });

  if (own) {
    if (!own.targetUrl) return failed(404, "This short link does not exist.");
    url = own.targetUrl;
  }
  if (!isGoogleFormUrl(url)) {
    throw new Error(
      "Only Google Forms links (docs.google.com/forms, forms.gle) and this server's /f/ links can be checked."
    );
  }

  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetch(url, {
        redirect: "manual",
        signal,
        headers: { "Accept-Language": "en" },
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        const next = new URL(location, url);
        if (next.protocol === "https:" && next.hostname === "accounts.google.com") {
          return failed(response.status, "People must sign in to Google, or have permission, to open this form.");
        }
        if (!isGoogleFormUrl(next.href)) throw new Error("The link leads away from Google Forms.");
        url = next.href;
        continue;
      }

      const page = await readPage(response);
      if (response.status === 404 || response.status === 410) {
        return failed(response.status, "No form exists at this link.");
      }
      if (new URL(url).hostname !== "docs.google.com") {
        return failed(response.status, "The link does not open a Google Form.");
      }
      return result(readForm(response.status, new URL(url).pathname, page));
    }
  } catch (error) {
    if (signal.aborted) {
      throw new Error("Google did not answer within 5 seconds. Try again.", { cause: error });
    }
    throw error;
  }
  throw new Error("The link redirects too many times.");
}

function readForm(statusCode: number, path: string, page: string) {
  const title = decode(/<title[^>]*>([^<]*)/i.exec(page)?.[1] ?? "").trim();
  const closed = path.endsWith("/closedform") || /no longer accepting responses/i.test(page);
  const restricted = statusCode === 401 || statusCode === 403 || /you need permission/i.test(page);
  // Google puts the questions in this variable only when the form can be filled in.
  const open = statusCode === 200 && !closed && !restricted && page.includes("FB_PUBLIC_LOAD_DATA_");
  const isPublic = statusCode === 200 && !restricted && (open || closed);
  return {
    ok: open,
    statusCode,
    ...(isPublic && title ? { formTitle: title } : {}),
    isPublic,
    acceptingResponses: open,
    ...(open
      ? {}
      : {
          problem: closed
            ? "The form is closed and does not accept responses."
            : restricted
              ? "People need permission to open this form."
              : "The link opens, but does not show a form that people can fill in.",
        }),
  };
}

async function readPage(response: Response): Promise<string> {
  const decoder = new TextDecoder();
  let page = "";
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += (chunk as Uint8Array).byteLength;
    if (size > MAX_BYTES) break;
    page += decoder.decode(chunk, { stream: true });
  }
  return page;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,6})|#x([\da-f]{1,5})|(amp|lt|gt|quot|apos));/gi, (_all, dec, hex, name) =>
    name
      ? NAMED[(name as string).toLowerCase()]
      : String.fromCodePoint(dec ? Number(dec) : parseInt(hex as string, 16))
  );
}
