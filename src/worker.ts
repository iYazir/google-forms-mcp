import type { AddressInfo } from "node:net";
import { handleAsNodeRequest } from "cloudflare:node";
import { DurableObject } from "cloudflare:workers";
import home from "../docs/index.md";
import privacy from "../docs/PRIVACY.md";
import terms from "../docs/TERMS.md";
import { createApp } from "./app.js";
import { TokenCipher } from "./crypto.js";
import { SqlShortLinkStore, SqlTokenStore } from "./sqlStores.js";

interface Env {
  SERVER: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
  PUBLIC_BASE_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  GOOGLE_CONNECTED_APPS_FILE?: string;
  /** "true" shows docs/ as the home, privacy and terms pages. */
  SITE_PAGES?: string;
  GOOGLE_SITE_VERIFICATION?: string;
}

/**
 * The whole server runs in one Durable Object: it has its own database, and the
 * free plan gives it far more processing time per request than a plain Worker.
 */
export class FormsServer extends DurableObject<Env> {
  private readonly port: number;

  constructor(ctx: ConstructorParameters<typeof DurableObject<Env>>[0], env: Env) {
    super(ctx, env);
    const publicBaseUrl = env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
    if (!publicBaseUrl || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      throw new Error("Set PUBLIC_BASE_URL, GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.");
    }
    const sql = ctx.storage.sql;
    const server = createApp({
      publicBaseUrl,
      googleClientId: env.GOOGLE_CLIENT_ID,
      googleClientSecret: env.GOOGLE_CLIENT_SECRET,
      tokenStore: new SqlTokenStore(sql, new TokenCipher(env.TOKEN_ENCRYPTION_KEY?.trim())),
      shortLinkStore: new SqlShortLinkStore(sql),
      connectedAppsFile: env.GOOGLE_CONNECTED_APPS_FILE,
      sitePages:
        env.SITE_PAGES === "true"
          ? { home, privacy, terms, siteVerification: env.GOOGLE_SITE_VERIFICATION }
          : undefined,
      logSink: (line) => console.log(line),
      trustedProxies: 1,
    }).listen(0);
    this.port = (server.address() as AddressInfo).port;
  }

  fetch(request: Request) {
    return handleAsNodeRequest(this.port, request);
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    // Cloudflare also answers on plain HTTP, where a token could be read on the way.
    if (url.protocol === "http:" && env.PUBLIC_BASE_URL?.startsWith("https:")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Use HTTPS.", { status: 403 });
      }
      url.protocol = "https:";
      return Response.redirect(url.href, 301);
    }
    const headers = new Headers(request.headers);
    // Replaced, not appended: the caller could have sent any value.
    headers.set("X-Forwarded-For", request.headers.get("CF-Connecting-IP") ?? "127.0.0.1");
    return env.SERVER.getByName("main").fetch(new Request(request, { headers }));
  },
};
