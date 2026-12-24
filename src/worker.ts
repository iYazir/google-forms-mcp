import type { AddressInfo } from "node:net";
import { handleAsNodeRequest } from "cloudflare:node";
import { DurableObject } from "cloudflare:workers";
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
  fetch(request: Request, env: Env) {
    const headers = new Headers(request.headers);
    // Replaced, not appended: the caller could have sent any value.
    headers.set("X-Forwarded-For", request.headers.get("CF-Connecting-IP") ?? "127.0.0.1");
    return env.SERVER.getByName("main").fetch(new Request(request, { headers }));
  },
};
