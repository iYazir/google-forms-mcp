import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { createApp } from "../app.js";
import { GOOGLE_FORMS_SCOPES, GOOGLE_SCOPES, isAllowedRedirectUri, verifyPkceS256 } from "../auth.js";
import { TokenCipher } from "../crypto.js";
import { FirestoreTokenStore } from "../firestoreTokenStore.js";
import { fakeFirestore } from "./fakeFirestore.js";

const REDIRECT = "https://client.example/callback";
const VERIFIER = "v".repeat(64);
const CHALLENGE = crypto.createHash("sha256").update(VERIFIER).digest("base64url");
const realFetch = globalThis.fetch;

let base = "";
let close: () => void;
let logs: string[] = [];
/** Replies for Google's token endpoint and Forms API. */
let google: (url: string, body: string) => Response;

const tokenReply = (extra: object = {}) =>
  Response.json({
    access_token: "google-access",
    refresh_token: "google-refresh",
    expires_in: 3600,
    scope: GOOGLE_SCOPES.join(" "),
    ...extra,
  });

async function start(oauthRequestsPerMinute = 10_000) {
  logs = [];
  const tokenStore = new FirestoreTokenStore(fakeFirestore().db, new TokenCipher("ab".repeat(32)));
  // The port is only known after listening, and the config needs the URL.
  const config = {
    publicBaseUrl: "",
    googleClientId: "gid",
    googleClientSecret: "google-client-secret",
    tokenStore,
    logSink: (line: string) => void logs.push(line),
    oauthRequestsPerMinute,
  };
  const http = await import("node:http");
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = config.publicBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on("request", createApp(config));
  close = () => {
    server.closeAllConnections();
    server.close();
  };
}

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    String(input).includes("googleapis.com")
      ? google(String(input), String(init?.body ?? ""))
      : realFetch(input, init)) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});
beforeEach(async () => {
  google = () => tokenReply();
  await start();
});
afterEach(() => close());

const get = (path: string, headers: Record<string, string> = {}) =>
  realFetch(base + path, { redirect: "manual", headers });
const postForm = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
  realFetch(base + path, {
    method: "POST",
    redirect: "manual",
    headers,
    body: new URLSearchParams(body),
  });
const register = (body: unknown) =>
  realFetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const newClient = async (name = "Test app"): Promise<string> =>
  ((await (await register({ redirect_uris: [REDIRECT], client_name: name })).json()) as any).client_id;
const authorizePath = (clientId: string, overrides: Record<string, string> = {}) =>
  `/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "client-state",
    ...overrides,
  })}`;
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .filter((c) => !c.endsWith("="))
    .join("; ");
const locationOf = (res: Response) => new URL(res.headers.get("location")!);

async function approve(clientId: string) {
  const page = await get(authorizePath(clientId));
  const consentId = /name="consent_id" value="([^"]+)"/.exec(await page.text())![1]!;
  const res = await postForm("/oauth/consent", { consent_id: consentId }, { cookie: cookieOf(page) });
  return { res, cookie: cookieOf(res), state: locationOf(res).searchParams.get("state")! };
}
async function getCode(clientId: string) {
  const { cookie, state } = await approve(clientId);
  return locationOf(await get(`/oauth/callback?code=g&state=${state}`, { cookie }));
}
const exchange = (clientId: string, code: string, overrides: Record<string, string> = {}) =>
  postForm("/oauth/token", {
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: VERIFIER,
    redirect_uri: REDIRECT,
    ...overrides,
  });
async function signIn(clientId: string) {
  const code = (await getCode(clientId)).searchParams.get("code")!;
  return (await (await exchange(clientId, code)).json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };
}
const refresh = (clientId: string, token: string) =>
  postForm("/oauth/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: token });
const rpc = (method: string, params: object, token?: string) =>
  realFetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
const rpcResult = async (res: Response) =>
  ((await res.json()) as any).result;

describe("metadata and health", () => {
  it("serves RFC 9728 and RFC 8414 documents", async () => {
    for (const suffix of ["", "/mcp"]) {
      const doc = (await (await get(`/.well-known/oauth-protected-resource${suffix}`)).json()) as any;
      assert.equal(doc.resource, `${base}/mcp`);
      assert.deepEqual(doc.authorization_servers, [base]);
      assert.deepEqual(doc.scopes_supported, GOOGLE_SCOPES);
    }
    const doc = (await (await get("/.well-known/oauth-authorization-server")).json()) as any;
    assert.equal(doc.issuer, base);
    assert.equal(doc.authorization_endpoint, `${base}/oauth/authorize`);
    assert.equal(doc.token_endpoint, `${base}/oauth/token`);
    assert.equal(doc.registration_endpoint, `${base}/oauth/register`);
    assert.deepEqual(doc.code_challenge_methods_supported, ["S256"]);
  });
  it("reports health and allows CORS preflight", async () => {
    assert.equal((await get("/health")).status, 200);
    const res = await realFetch(`${base}/mcp`, { method: "OPTIONS" });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  });
});

describe("PKCE and client registration", () => {
  it("verifies S256, including the RFC 7636 example", () => {
    assert.ok(
      verifyPkceS256(
        "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
      )
    );
    assert.ok(!verifyPkceS256("w".repeat(64), CHALLENGE));
    const short = crypto.createHash("sha256").update("short").digest("base64url");
    assert.ok(!verifyPkceS256("short", short));
  });
  it("registers a public client", async () => {
    const res = await register({ redirect_uris: [REDIRECT] });
    assert.equal(res.status, 201);
    const body = (await res.json()) as any;
    assert.match(body.client_id, /^mcp_/);
    assert.equal(body.token_endpoint_auth_method, "none");
  });
  it("accepts only safe redirect URIs", async () => {
    for (const uri of [REDIRECT, "http://127.0.0.1:3000/cb", "http://localhost/cb", "cursor://x/cb"]) {
      assert.ok(isAllowedRedirectUri(uri), uri);
    }
    for (const uri of ["http://evil.example/cb", "javascript:alert(1)", "data:text/html,x", `${REDIRECT}#f`, "nope", 5]) {
      assert.ok(!isAllowedRedirectUri(uri), String(uri));
      assert.equal((await register({ redirect_uris: [uri] })).status, 400);
    }
    assert.equal((await register({})).status, 400);
  });
});

describe("sign-in", () => {
  it("completes the whole flow and calls a tool", async () => {
    const clientId = await newClient();
    const back = await getCode(clientId);
    assert.equal(back.origin + back.pathname, REDIRECT);
    assert.equal(back.searchParams.get("state"), "client-state");

    const res = await exchange(clientId, back.searchParams.get("code")!);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const tokens = (await res.json()) as any;
    assert.notEqual(tokens.access_token, "google-access");
    assert.ok(tokens.expires_in <= 3540);

    google = (url) =>
      url.includes("/responses")
        ? Response.json({
            responses: [
              {
                responseId: "r",
                respondentEmail: "person@example.com",
                answers: { q: { textAnswers: { answers: [{ value: "private answer" }] } } },
              },
            ],
          })
        : Response.json({ items: [{ title: "Name", questionItem: { question: { questionId: "q" } } }] });
    const result = await rpcResult(
      await rpc("tools/call", { name: "list_form_responses", arguments: { formId: "F" } }, tokens.access_token)
    );
    assert.match(result.content[0].text, /"Name": "private answer"/);

    const entry = JSON.parse(logs.at(-1)!);
    assert.equal(entry.tool, "list_form_responses");
    assert.equal(entry.status, "ok");
    const everything = logs.join("\n");
    for (const secret of ["google-access", "google-refresh", tokens.access_token, "person@example.com", "private answer"]) {
      assert.ok(!everything.includes(secret), secret);
    }
  });

  it("never redirects for an unknown client or unregistered redirect_uri", async () => {
    const clientId = await newClient();
    for (const path of [
      authorizePath("mcp_unknown"),
      authorizePath(clientId, { redirect_uri: "https://evil.example/steal" }),
      authorizePath(clientId, { redirect_uri: `${REDIRECT}/../steal` }),
    ]) {
      const res = await get(path);
      assert.equal(res.status, 400);
      assert.equal(res.headers.get("location"), null);
    }
  });

  it("requires S256 PKCE and the right resource", async () => {
    const clientId = await newClient();
    for (const [overrides, error] of [
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge: "" }, "invalid_request"],
      [{ resource: "https://other.example/mcp" }, "invalid_target"],
    ] as Array<[Record<string, string>, string]>) {
      const res = await get(authorizePath(clientId, overrides));
      assert.equal(locationOf(res).searchParams.get("error"), error);
    }
    assert.equal((await get(authorizePath(clientId, { resource: `${base}/mcp` }))).status, 200);
  });

  it("shows an unframeable, escaped consent page before Google", async () => {
    const res = await get(authorizePath(await newClient("<script>alert(1)</script>")));
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes(REDIRECT));
    assert.match(res.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
  });

  it("rejects approval or callback from another browser", async () => {
    const clientId = await newClient();
    const page = await get(authorizePath(clientId));
    const consentId = /name="consent_id" value="([^"]+)"/.exec(await page.text())![1]!;
    assert.equal((await postForm("/oauth/consent", { consent_id: consentId })).status, 400);

    // An attacker approves their own client, then sends the Google link to a victim.
    const { state } = await approve(clientId);
    assert.equal((await get(`/oauth/callback?code=g&state=${state}`)).status, 400);
  });

  it("asks Google for the Forms scopes, drive.file and nothing else", async () => {
    const allowed = [
      "https://www.googleapis.com/auth/forms.body",
      "https://www.googleapis.com/auth/forms.responses.readonly",
      "https://www.googleapis.com/auth/drive.file",
    ];
    assert.deepEqual(GOOGLE_SCOPES, allowed);

    const toGoogle = locationOf((await approve(await newClient())).res);
    assert.equal(toGoogle.host, "accounts.google.com");
    assert.deepEqual(toGoogle.searchParams.get("scope")!.split(" "), allowed);
    assert.equal(toGoogle.searchParams.get("include_granted_scopes"), null);

    for (const path of ["oauth-protected-resource", "oauth-authorization-server"]) {
      const metadata = (await (await get(`/.well-known/${path}`)).json()) as any;
      assert.deepEqual(metadata.scopes_supported, allowed);
    }
    // No other Google scope may appear anywhere in the shipped code.
    const dist = new URL("../", import.meta.url);
    for (const name of readdirSync(dist).filter((file) => file.endsWith(".js"))) {
      const scopes = readFileSync(new URL(name, dist), "utf8").match(/googleapis\.com\/auth\/[\w.]+/g) ?? [];
      for (const scope of scopes) assert.ok(allowed.includes(`https://www.${scope}`), `${name}: ${scope}`);
    }
  });

  it("passes refusals and missing permissions back to the client", async () => {
    const clientId = await newClient();
    const denied = await approve(clientId);
    const res = await get(`/oauth/callback?error=access_denied&state=${denied.state}`, { cookie: denied.cookie });
    assert.equal(locationOf(res).searchParams.get("error"), "access_denied");

    for (const broad of ["drive", "drive.readonly", "drive.metadata"]) {
      const scope = [...GOOGLE_SCOPES, `https://www.googleapis.com/auth/${broad}`].join(" ");
      google = () => tokenReply({ scope });
      assert.equal((await getCode(clientId)).searchParams.get("error"), "access_denied");
    }
    // People may refuse the Drive permission and still use everything else.
    google = () => tokenReply({ scope: GOOGLE_FORMS_SCOPES.join(" ") });
    assert.ok((await getCode(clientId)).searchParams.get("code"));
    google = () => tokenReply({ scope: GOOGLE_FORMS_SCOPES[0] });
    assert.equal((await getCode(clientId)).searchParams.get("error"), "access_denied");
    google = () => {
      throw new Error("network down");
    };
    assert.equal((await getCode(clientId)).searchParams.get("error"), "server_error");
  });

  it("binds codes to the client, verifier and redirect_uri, once only", async () => {
    const clientId = await newClient();
    const other = await newClient();
    const code = async () => (await getCode(clientId)).searchParams.get("code")!;
    assert.equal((await exchange(other, await code())).status, 400);
    assert.equal((await exchange(clientId, await code(), { code_verifier: "w".repeat(64) })).status, 400);
    assert.equal((await exchange(clientId, await code(), { redirect_uri: "https://x.example" })).status, 400);
    const once = await code();
    assert.equal((await exchange(clientId, once)).status, 200);
    assert.equal((await exchange(clientId, once)).status, 400);
  });
});

describe("refresh", () => {
  it("rotates both tokens and binds them to the client", async () => {
    const clientId = await newClient();
    const first = await signIn(clientId);
    assert.equal((await refresh(await newClient(), first.refresh_token)).status, 400);

    google = (_url, body) => {
      assert.match(body, /refresh_token=google-refresh/);
      return tokenReply({ refresh_token: undefined });
    };
    const second = (await (await refresh(clientId, first.refresh_token)).json()) as typeof first;
    assert.notEqual(second.refresh_token, first.refresh_token);
    assert.equal((await refresh(clientId, first.refresh_token)).status, 400);
    assert.equal((await rpc("tools/list", {}, first.access_token)).status, 401);
    assert.equal((await rpc("tools/list", {}, second.access_token)).status, 200);
  });
  it("keeps the same refresh token for Gemini's relay, as Google asks", async () => {
    const relay = "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-1";
    const clientId = ((await (await register({ redirect_uris: [relay] })).json()) as any).client_id;
    const page = await get(authorizePath(clientId, { redirect_uri: relay }));
    const consentId = /name="consent_id" value="([^"]+)"/.exec(await page.text())![1]!;
    assert.doesNotMatch(page.headers.get("content-security-policy")!, /form-action/);
    const ok = await postForm("/oauth/consent", { consent_id: consentId }, { cookie: cookieOf(page) });
    const back = locationOf(
      await get(`/oauth/callback?code=g&state=${locationOf(ok).searchParams.get("state")}`, { cookie: cookieOf(ok) })
    );
    // This client identifies itself with a Basic header instead of the body.
    const res = await postForm(
      "/oauth/token",
      { grant_type: "authorization_code", code: back.searchParams.get("code")!, code_verifier: VERIFIER, redirect_uri: relay },
      { authorization: `Basic ${Buffer.from(`${clientId}:`).toString("base64")}` }
    );
    const first = (await res.json()) as any;
    for (let i = 0; i < 2; i++) {
      const next = (await (await refresh(clientId, first.refresh_token)).json()) as any;
      assert.equal(next.refresh_token, first.refresh_token);
      assert.equal((await rpc("tools/list", {}, next.access_token)).status, 200);
    }
  });
  it("keeps the session through a Google outage, but not a revocation", async () => {
    const clientId = await newClient();
    const tokens = await signIn(clientId);
    google = () => new Response("", { status: 500 });
    assert.equal((await refresh(clientId, tokens.refresh_token)).status, 503);
    google = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    assert.equal((await refresh(clientId, tokens.refresh_token)).status, 400);
    assert.equal((await rpc("tools/list", {}, tokens.access_token)).status, 401);
  });
});

describe("/mcp", () => {
  it("challenges anonymous callers, even when GOOGLE_ACCESS_TOKEN is set", async () => {
    process.env.GOOGLE_ACCESS_TOKEN = "operator-token";
    try {
      const res = await rpc("tools/list", {});
      assert.equal(res.status, 401);
      assert.match(res.headers.get("www-authenticate")!, /resource_metadata="[^"]+oauth-protected-resource\/mcp"/);
      assert.equal((await rpc("tools/list", {}, "google-access")).status, 401);
    } finally {
      delete process.env.GOOGLE_ACCESS_TOKEN;
    }
  });
  it("offers a logo that clients can load", async () => {
    const { access_token } = await signIn(await newClient());
    const { serverInfo } = await rpcResult(
      await rpc(
        "initialize",
        { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } },
        access_token
      )
    );
    assert.equal(serverInfo.icons.length, 2);
    for (const { src, mimeType } of serverInfo.icons) {
      const res = await realFetch(src);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type")!.split(";")[0], mimeType);
    }
    assert.equal((await get("/favicon.ico")).status, 200);
  });
  it("does not create a second form when a request is repeated", async () => {
    const { access_token } = await signIn(await newClient());
    let created = 0;
    let fail = true;
    google = (url) => {
      if (!url.endsWith("/v1/forms")) return Response.json({});
      if (fail) return Response.json({}, { status: 503 });
      return Response.json({ formId: `F${++created}`, responderUri: "https://forms.example/1" });
    };
    const create = async (title: string) =>
      rpcResult(
        await rpc(
          "tools/call",
          { name: "create_google_form", arguments: { title, questions: [{ title: "Q", type: "short_text" }] } },
          access_token
        )
      );
    // A failure is not remembered, so the user can try again.
    assert.equal((await create("A")).isError, true);
    fail = false;
    const [first, second] = await Promise.all([create("A"), create("A")]);
    assert.equal(created, 1);
    for (const result of [first, second]) assert.match(result.content[0].text, /F1/);
    await create("B");
    assert.equal(created, 2);
  });
  it("exports CSV with a byte order mark for Excel, unless told not to", async () => {
    const { access_token } = await signIn(await newClient());
    google = (url) =>
      url.includes("/responses")
        ? Response.json({
            responses: [{ responseId: "r", answers: { q: { textAnswers: { answers: [{ value: "نعم، شكراً" }] } } } }],
          })
        : Response.json({ items: [{ title: "هل ستحضر؟", questionItem: { question: { questionId: "q" } } }] });
    const run = async (args: object) =>
      (
        await rpcResult(
          await rpc(
            "tools/call",
            { name: "export_responses_csv", arguments: { formId: "F", ...args } },
            access_token
          )
        )
      ).content[0].text as string;
    const plain = "responseId,submittedAt,respondentEmail,هل ستحضر؟\r\nr,,,نعم، شكراً";
    assert.equal(await run({}), `\uFEFF${plain}`);
    assert.deepEqual([...Buffer.from(await run({})).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.equal(await run({ includeBom: false }), plain);
  });
  it("returns a short link that redirects to the new form", async () => {
    const { access_token } = await signIn(await newClient());
    const responderUri = "https://docs.google.com/forms/d/e/NEW/viewform";
    let created = 0;
    google = (url) => {
      if (url.endsWith("/v1/forms")) created++;
      return Response.json({ formId: "F", responderUri });
    };
    const call = async (name: string, args: object) =>
      (await rpcResult(await rpc("tools/call", { name, arguments: args }, access_token))) as any;
    const create = async (extra: object) =>
      call("create_google_form", { title: "T", questions: [{ title: "Q", type: "date" }], ...extra });

    const { shortUrl } = JSON.parse((await create({})).content[0].text);
    assert.ok(shortUrl.startsWith(`${base}/f/`));
    const res = await get(new URL(shortUrl).pathname);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), responderUri);
    assert.equal(res.headers.get("cache-control"), "public, max-age=300");
    const missing = await get("/f/unknown");
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as any).error, "not_found");

    assert.ok(!("shortUrl" in JSON.parse((await create({ createShortLink: false })).content[0].text)));
    assert.match(JSON.parse((await create({ customSlug: "team" })).content[0].text).shortUrl, /\/f\/team$/);
    // A bad or taken slug is refused before any form is made.
    const before = created;
    for (const [title, customSlug] of [["T2", "team"], ["T3", "a b"]]) {
      assert.equal((await create({ title, customSlug })).isError, true);
    }
    assert.equal(created, before);

    for (const questions of [[], [{ title: "", type: "date" }], [{ title: "Q", type: "scale", scaleHigh: 11 }]]) {
      assert.equal((await create({ title: "T4", questions })).isError, true);
    }
    assert.equal(created, before);

    const link = await call("shorten_form_link", { url: responderUri, customSlug: "again" });
    assert.equal(JSON.parse(link.content[0].text).slug, "again");
    assert.equal((await call("shorten_form_link", { url: "https://evil.example/" })).isError, true);
    assert.equal((await call("verify_form_link", { url: "http://127.0.0.1/" })).isError, true);
  });
  it("lists every tool, documented and annotated", async () => {
    const { access_token } = await signIn(await newClient());
    const { tools } = await rpcResult(await rpc("tools/list", {}, access_token));
    assert.deepEqual(tools.map((t: any) => t.name).sort(), [
      "analyze_responses",
      "copy_google_form",
      "create_form_from_template",
      "create_google_form",
      "delete_google_form",
      "edit_form_items",
      "export_responses_csv",
      "get_google_form",
      "get_share_links",
      "grade_quiz",
      "list_form_responses",
      "list_my_forms",
      "set_form_publish_settings",
      "share_google_form",
      "shorten_form_link",
      "summarize_responses",
      "update_google_form",
      "verify_form_link",
    ]);
    for (const tool of tools) {
      assert.equal(typeof tool.annotations.destructiveHint, "boolean");
      for (const [name, field] of Object.entries<any>(tool.inputSchema.properties)) {
        assert.ok(field.description, `${tool.name}.${name} has no description`);
      }
    }
    // Some AI apps accept only part of JSON Schema: no "uri" format, and 32-bit integers.
    const schemas = JSON.stringify(tools.map((tool: any) => tool.inputSchema));
    assert.doesNotMatch(schemas, /"(format|pattern)":|9007199254740991/);
    // Calls written for version 1.0 must stay valid.
    const required = Object.fromEntries(tools.map((t: any) => [t.name, t.inputSchema.required]));
    assert.deepEqual(required.create_google_form, ["title", "questions"]);
    assert.deepEqual(required.update_google_form, ["formId"]);
    assert.deepEqual(required.export_responses_csv, ["formId"]);
  });
  it("logs Google failures by status only", async () => {
    const { access_token } = await signIn(await newClient());
    google = () => Response.json({ error: { message: "quoted private title" } }, { status: 404 });
    const result = await rpcResult(
      await rpc("tools/call", { name: "get_google_form", arguments: { formId: "F" } }, access_token)
    );
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(logs.at(-1)!).errorCode, "google_404");
    assert.ok(!logs.join().includes("quoted private title"));
  });
  it("answers 405 to GET, and 400 to malformed JSON", async () => {
    assert.equal((await get("/mcp")).status, 405);
    const { access_token } = await signIn(await newClient());
    const res = await realFetch(`${base}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" },
      body: "{",
    });
    assert.equal(res.status, 400);
  });
});

describe("rate limiting", () => {
  it("limits OAuth routes per address", async () => {
    close();
    await start(3);
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await register({})).status);
    assert.deepEqual(statuses, [400, 400, 400, 429]);
  });
});
