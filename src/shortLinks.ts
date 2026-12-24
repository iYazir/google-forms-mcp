import { randomInt } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Firestore } from "@google-cloud/firestore";

export interface ShortLink {
  slug: string;
  targetUrl: string;
  formId?: string;
  createdAt: string;
}

export interface ShortLinkStore {
  /** Saves a new link. Returns false, and changes nothing, if the slug is taken. */
  create(link: ShortLink): Promise<boolean>;
  get(slug: string): Promise<ShortLink | null>;
}

/** Give it a path to keep links across restarts of one local server. */
export class InMemoryShortLinkStore implements ShortLinkStore {
  private readonly links = new Map<string, ShortLink>();

  constructor(private readonly path?: string) {
    if (!path || !existsSync(path)) return;
    for (const link of JSON.parse(readFileSync(path, "utf8")) as ShortLink[]) {
      this.links.set(link.slug, link);
    }
  }

  async create(link: ShortLink): Promise<boolean> {
    if (this.links.has(link.slug)) return false;
    this.links.set(link.slug, link);
    if (this.path) {
      writeFileSync(`${this.path}.tmp`, JSON.stringify([...this.links.values()]), { mode: 0o600 });
      renameSync(`${this.path}.tmp`, this.path);
    }
    return true;
  }

  async get(slug: string): Promise<ShortLink | null> {
    return this.links.get(slug) ?? null;
  }
}

export const SHORT_LINK_COLLECTION = "short_links";
const ALREADY_EXISTS = 6;

export class FirestoreShortLinkStore implements ShortLinkStore {
  constructor(private readonly db: Firestore) {}

  async create(link: ShortLink): Promise<boolean> {
    try {
      await this.doc(link.slug).create({ ...link });
      return true;
    } catch (error) {
      if ((error as { code?: unknown }).code === ALREADY_EXISTS) return false;
      throw error;
    }
  }

  async get(slug: string): Promise<ShortLink | null> {
    return ((await this.doc(slug).get()).data() as ShortLink | undefined) ?? null;
  }

  // The prefix avoids IDs such as "__name__", which Firestore reserves.
  private doc(slug: string) {
    return this.db.collection(SHORT_LINK_COLLECTION).doc(`s_${slug}`);
  }
}

/** The only addresses that links may lead to. Anything else would be an open redirect. */
export function isGoogleFormUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
  return url.hostname === "forms.gle"
    ? url.pathname.length > 1
    : url.hostname === "docs.google.com" && url.pathname.startsWith("/forms/");
}

const SLUG = /^[a-zA-Z0-9_-]{3,40}$/;
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const randomSlug = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
const taken = (slug: string) => new Error(`The custom slug "${slug}" is already taken. Choose another.`);

export const SHORTENER_PROVIDERS = ["builtin", "isgd", "tinyurl"] as const;
export type ShortenerProvider = (typeof SHORTENER_PROVIDERS)[number];

export function shortenerProvider(env: NodeJS.ProcessEnv): ShortenerProvider {
  const value = env.SHORTENER_PROVIDER?.trim() || "builtin";
  const provider = SHORTENER_PROVIDERS.find((name) => name === value);
  if (!provider) throw new Error(`SHORTENER_PROVIDER must be one of: ${SHORTENER_PROVIDERS.join(", ")}.`);
  return provider;
}

const EXTERNAL = {
  isgd: { api: "https://is.gd/create.php?format=simple&url=", host: "is.gd" },
  tinyurl: { api: "https://tinyurl.com/api-create.php?url=", host: "tinyurl.com" },
};
const EXTERNAL_TIMEOUT_MS = 3_000;

export interface ShortLinkResult {
  shortUrl: string;
  targetUrl: string;
  slug?: string;
  note?: string;
}

export class LinkShortener {
  constructor(
    private readonly options: {
      /** Absent over stdio, where there is no web server to answer /f/ links. */
      publicBaseUrl?: string;
      store: ShortLinkStore;
      provider?: ShortenerProvider;
    }
  ) {}

  get available(): boolean {
    return Boolean(this.options.publicBaseUrl) || (this.options.provider ?? "builtin") !== "builtin";
  }

  /** Call before creating a form, so that a bad slug does not leave one behind. */
  async checkSlug(slug: string): Promise<void> {
    if (!this.options.publicBaseUrl) throw new Error("customSlug needs the remote (HTTP) server.");
    if (!SLUG.test(slug)) {
      throw new Error("customSlug must be 3 to 40 letters, digits, hyphens or underscores.");
    }
    if (await this.options.store.get(slug)) throw taken(slug);
  }

  async shorten(targetUrl: string, customSlug?: string, formId?: string): Promise<ShortLinkResult> {
    if (!isGoogleFormUrl(targetUrl)) {
      throw new Error("Only https://docs.google.com/forms/ and https://forms.gle/ links can be shortened.");
    }
    if (!this.available) {
      throw new Error("Short links need the remote (HTTP) server, or SHORTENER_PROVIDER set to isgd or tinyurl.");
    }
    if (customSlug !== undefined) await this.checkSlug(customSlug);

    const { publicBaseUrl, provider = "builtin" } = this.options;
    // A custom slug only exists on this server, so it skips the outside service.
    const external =
      provider !== "builtin" && customSlug === undefined ? await shortenOutside(provider, targetUrl) : null;
    if (!publicBaseUrl) {
      if (!external) throw new Error("The link service did not answer. Use the full link.");
      return { shortUrl: external, targetUrl };
    }

    const slug = await this.save(targetUrl, customSlug, formId);
    const local = ["localhost", "127.0.0.1"].includes(new URL(publicBaseUrl).hostname);
    return {
      shortUrl: external ?? `${publicBaseUrl}/f/${slug}`,
      targetUrl,
      slug,
      ...(local && !external
        ? { note: "This short link works only on this computer. Share the full link instead." }
        : {}),
    };
  }

  /** The target of one of this server's own /f/ links, or undefined for any other URL. */
  async resolveOwn(value: string): Promise<{ targetUrl: string | null } | undefined> {
    const { publicBaseUrl, store } = this.options;
    if (!publicBaseUrl || !URL.canParse(value)) return undefined;
    const url = new URL(value);
    if (url.origin !== new URL(publicBaseUrl).origin || !url.pathname.startsWith("/f/")) return undefined;
    return { targetUrl: (await store.get(url.pathname.slice(3)))?.targetUrl ?? null };
  }

  private async save(targetUrl: string, customSlug?: string, formId?: string): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const slug = customSlug ?? randomSlug();
      const link = { slug, targetUrl, ...(formId ? { formId } : {}), createdAt: new Date().toISOString() };
      if (await this.options.store.create(link)) return slug;
      if (customSlug) throw taken(customSlug);
    }
    throw new Error("Could not find a free short link. Try again.");
  }
}

async function shortenOutside(provider: keyof typeof EXTERNAL, targetUrl: string): Promise<string | null> {
  const { api, host } = EXTERNAL[provider];
  try {
    const response = await fetch(api + encodeURIComponent(targetUrl), {
      signal: AbortSignal.timeout(EXTERNAL_TIMEOUT_MS),
    });
    const url = new URL((await response.text()).trim());
    return response.ok && url.protocol === "https:" && url.hostname === host ? url.href : null;
  } catch {
    return null;
  }
}
