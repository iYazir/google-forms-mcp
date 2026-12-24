import crypto from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import { randomToken, safeEqual, sha256Hex } from "./crypto.js";
import type { AuthRequest, TokenStore } from "./tokenStore.js";

/** Without these two the server cannot work, so signing in needs both. */
export const GOOGLE_FORMS_SCOPES = [
  "https://www.googleapis.com/auth/forms.body",
  "https://www.googleapis.com/auth/forms.responses.readonly",
];

/** Limited to files made with this app. Used to list, delete, copy and share forms. */
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/**
 * The only Google permissions this server asks for. Never add a broader Drive scope:
 * those are "restricted" and need a paid security assessment. A test enforces this.
 */
export const GOOGLE_SCOPES = [...GOOGLE_FORMS_SCOPES, DRIVE_FILE_SCOPE];

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LOGIN_TTL = 10 * MINUTE;
const CODE_TTL = 5 * MINUTE;
const REFRESH_TTL = 30 * DAY;
const CLIENT_TTL = 365 * DAY;

export interface OAuthConfig {
  publicBaseUrl: string;
  googleClientId: string;
  googleClientSecret: string;
  tokenStore: TokenStore;
}

interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const computed = crypto.createHash("sha256").update(verifier).digest("base64url");
  return safeEqual(computed, challenge);
}

/** HTTPS, loopback HTTP, or a native app's private scheme such as cursor://. */
export function isAllowedRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") {
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  }
  return ![
    "javascript:", "data:", "vbscript:", "file:", "blob:", "about:",
    "ftp:", "ws:", "wss:", "view-source:", "filesystem:",
  ].includes(url.protocol);
}

/** Gemini's connectors return through these Google relays. */
const GOOGLE_RELAY = /^https:\/\/oauth-redirect(-sandbox|-test)?\.googleusercontent\.com\//;

/** Parsed JSON or form fields. The values are untrusted. */
const fields = (req: Request) => (req.body ?? {}) as Record<string, unknown>;

/** The client_id may arrive in the body or, from some clients, in a Basic header. */
function tokenRequestClientId(req: Request): string {
  const inBody = text(fields(req).client_id);
  const basic = /^Basic +(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  if (inBody || !basic) return inBody;
  try {
    return decodeURIComponent(Buffer.from(basic, "base64").toString("utf8").split(":")[0] ?? "");
  } catch {
    return "";
  }
}

/** Express 4 does not catch async rejections; without this a failed fetch kills the process. */
export function asyncRoute(
  handler: (req: Request, res: Response) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next);
  };
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function clientRedirect(
  request: Pick<AuthRequest, "redirectUri" | "state">,
  params: Record<string, string>
): string {
  const url = new URL(request.redirectUri);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (request.state) url.searchParams.set("state", request.state);
  return url.toString();
}

function consentPage(
  clientName: string,
  consentId: string,
  request: AuthRequest,
  hasPrivacyPage: boolean
): string {
  const denyUrl = clientRedirect(request, { error: "access_denied" });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Allow access to Google Forms?</title>
<link rel="icon" type="image/svg+xml" href="/logo.svg">
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#1f1f1f;background:#fff}
code{overflow-wrap:anywhere}button,a.deny{font:inherit;padding:.6rem 1.2rem;border-radius:.4rem}
button{background:#0b3b45;color:#fff;border:0;cursor:pointer}a.deny{color:#1f1f1f}
</style></head><body>
<img src="/logo.svg" alt="" width="64" height="64" style="border-radius:22%">
<h1>Allow access to Google Forms?</h1>
<p>An app calling itself <strong>${escapeHtml(clientName)}</strong> wants to use your Google Forms through Forms MCP. This name is not verified.</p>
<p>It will be able to:</p>
<ul><li>See, create, edit, publish and delete all your Google Forms</li><li>Read all responses to your Google Forms</li><li>List, copy, share and move to trash the forms made with this app, and no other Google Drive files</li></ul>
<p>Access will be sent to:<br><code>${escapeHtml(request.redirectUri)}</code></p>
<p>Continue only if you just started connecting this app yourself.${hasPrivacyPage ? ' See our <a href="/privacy">Privacy Policy</a>.' : ""}</p>
<form method="post" action="/oauth/consent">
<input type="hidden" name="consent_id" value="${escapeHtml(consentId)}">
<button type="submit">Continue to Google</button>
<a class="deny" href="${escapeHtml(denyUrl)}">Cancel</a>
</form></body></html>`;
}

export function registerOAuthRoutes(app: Express, config: OAuthConfig, hasPrivacyPage = false) {
  const { publicBaseUrl, tokenStore } = config;
  const resource = `${publicBaseUrl}/mcp`;
  const callbackUrl = `${publicBaseUrl}/oauth/callback`;
  const secure = publicBaseUrl.startsWith("https://");

  // Each login step is tied to the browser that started it. Without this, an
  // attacker could approve their own client and hand a victim the Google link.
  const cookieName = (id: string) =>
    `${secure ? "__Host-" : ""}gforms_${sha256Hex(id).slice(0, 16)}`;

  function bindBrowser(res: Response, id: string): string {
    const secret = randomToken();
    res.cookie(cookieName(id), secret, {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/",
      maxAge: LOGIN_TTL,
    });
    return sha256Hex(secret);
  }

  function isSameBrowser(req: Request, id: string, binding: string): boolean {
    const prefix = `${cookieName(id)}=`;
    const cookie = (req.headers.cookie ?? "")
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix));
    return !!cookie && safeEqual(sha256Hex(cookie.slice(prefix.length)), binding);
  }

  const clearBinding = (res: Response, id: string) =>
    res.clearCookie(cookieName(id), { httpOnly: true, secure, sameSite: "lax", path: "/" });

  const requestGoogleTokens = (params: Record<string, string>) =>
    fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.googleClientId,
        client_secret: config.googleClientSecret,
        ...params,
      }),
      signal: AbortSignal.timeout(15_000),
    });

  async function issueTokens(
    res: Response,
    grant: {
      clientId: string;
      userId: string;
      googleAccessToken: string;
      googleRefreshToken?: string;
      googleExpiresAt: number;
    },
    keepRefreshToken?: string
  ) {
    const now = Date.now();
    // Never outlive the Google token behind it, so clients refresh in time.
    const expiresAt = Math.min(now + 60 * MINUTE, grant.googleExpiresAt - MINUTE);
    if (expiresAt <= now) {
      res.status(400).json({ error: "invalid_grant" });
      return;
    }
    const accessToken = randomToken();
    await tokenStore.put(
      "access",
      accessToken,
      { googleAccessToken: grant.googleAccessToken, userId: grant.userId },
      expiresAt
    );

    let refreshToken: string | undefined;
    if (grant.googleRefreshToken) {
      refreshToken = keepRefreshToken ?? randomToken();
      await tokenStore.put(
        "refresh",
        refreshToken,
        {
          clientId: grant.clientId,
          userId: grant.userId,
          googleRefreshToken: grant.googleRefreshToken,
          mcpAccessToken: accessToken,
        },
        now + REFRESH_TTL
      );
    }

    res.json({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: Math.floor((expiresAt - now) / 1000),
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
      scope: GOOGLE_SCOPES.join(" "),
    });
  }

  // RFC 9728. Clients try the path-suffixed form first.
  app.get(
    ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"],
    (_req, res) => {
      res.json({
        resource,
        authorization_servers: [publicBaseUrl],
        scopes_supported: GOOGLE_SCOPES,
        bearer_methods_supported: ["header"],
      });
    }
  );

  // RFC 8414
  app.get("/.well-known/oauth-authorization-server", (_req, res) => {
    res.json({
      issuer: publicBaseUrl,
      authorization_endpoint: `${publicBaseUrl}/oauth/authorize`,
      token_endpoint: `${publicBaseUrl}/oauth/token`,
      registration_endpoint: `${publicBaseUrl}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: GOOGLE_SCOPES,
    });
  });

  // RFC 7591 Dynamic Client Registration
  app.post(
    "/oauth/register",
    asyncRoute(async (req, res) => {
      const redirectUris = fields(req).redirect_uris;
      if (
        !Array.isArray(redirectUris) ||
        redirectUris.length === 0 ||
        redirectUris.length > 10 ||
        !redirectUris.every(isAllowedRedirectUri)
      ) {
        res.status(400).json({
          error: "invalid_redirect_uri",
          error_description: "Use HTTPS, loopback HTTP, or a native app scheme.",
        });
        return;
      }
      const clientId = `mcp_${randomToken(16)}`;
      const clientName = text(fields(req).client_name).trim().slice(0, 100) || "Unnamed app";
      await tokenStore.put(
        "client",
        clientId,
        { redirectUris, clientName },
        Date.now() + CLIENT_TTL
      );
      res.status(201).json({
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: clientName,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      });
    })
  );

  // Step 1: validate the request and ask the user to approve this client
  app.get(
    "/oauth/authorize",
    asyncRoute(async (req, res) => {
      const clientId = text(req.query.client_id);
      const redirectUri = text(req.query.redirect_uri);
      const client = clientId ? await tokenStore.get("client", clientId) : null;

      // Until both are verified, never redirect: that would be an open redirect.
      if (!client) {
        res.status(400).json({ error: "invalid_client", error_description: "Unknown client_id." });
        return;
      }
      if (!client.redirectUris.includes(redirectUri)) {
        res.status(400).json({
          error: "invalid_request",
          error_description: "redirect_uri does not match the registered value.",
        });
        return;
      }

      const request: AuthRequest = {
        clientId,
        redirectUri,
        codeChallenge: text(req.query.code_challenge),
        ...(text(req.query.state) ? { state: text(req.query.state) } : {}),
      };
      const fail = (error: string, description: string) =>
        res.redirect(clientRedirect(request, { error, error_description: description }));

      if (req.query.response_type !== "code") {
        fail("unsupported_response_type", "response_type must be code.");
        return;
      }
      if (
        req.query.code_challenge_method !== "S256" ||
        !/^[A-Za-z0-9_-]{43}$/.test(request.codeChallenge)
      ) {
        fail("invalid_request", "PKCE with S256 is required.");
        return;
      }
      // RFC 8707
      const target = text(req.query.resource).replace(/\/+$/, "");
      if (target && target !== resource && target !== publicBaseUrl) {
        fail("invalid_target", "Unknown resource.");
        return;
      }

      const consentId = randomToken();
      const browserBinding = bindBrowser(res, consentId);
      await tokenStore.put(
        "consent",
        consentId,
        { ...request, browserBinding },
        Date.now() + LOGIN_TTL
      );
      res
        .set({
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
          "X-Frame-Options": "DENY",
          "Referrer-Policy": "no-referrer",
        })
        .type("html")
        .send(consentPage(client.clientName, consentId, request, hasPrivacyPage));
    })
  );

  // Step 2: the user approved, so continue to Google
  app.post(
    "/oauth/consent",
    asyncRoute(async (req, res) => {
      const consentId = text(fields(req).consent_id);
      const consent = consentId ? await tokenStore.take("consent", consentId) : null;
      if (!consent || !isSameBrowser(req, consentId, consent.browserBinding)) {
        res.status(400).send("This approval page has expired. Start connecting again from your app.");
        return;
      }
      clearBinding(res, consentId);

      const googleState = randomToken();
      const browserBinding = bindBrowser(res, googleState);
      await tokenStore.put(
        "pending",
        googleState,
        { ...consent, browserBinding },
        Date.now() + LOGIN_TTL
      );

      const params = new URLSearchParams({
        client_id: config.googleClientId,
        redirect_uri: callbackUrl,
        response_type: "code",
        scope: GOOGLE_SCOPES.join(" "),
        access_type: "offline",
        prompt: "consent",
        state: googleState,
      });
      res.redirect(303, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
    })
  );

  // Step 3: Google returns here, and we issue our own code to the MCP client
  app.get(
    "/oauth/callback",
    asyncRoute(async (req, res) => {
      const googleState = text(req.query.state);
      const pending = googleState ? await tokenStore.take("pending", googleState) : null;
      if (!pending || !isSameBrowser(req, googleState, pending.browserBinding)) {
        res.status(400).send("This sign-in has expired. Start connecting again from your app.");
        return;
      }
      clearBinding(res, googleState);
      const fail = (error: string, description: string) =>
        res.redirect(clientRedirect(pending, { error, error_description: description }));

      const code = text(req.query.code);
      if (!code) {
        fail("access_denied", "Google sign-in was not completed.");
        return;
      }

      const response = await requestGoogleTokens({
        grant_type: "authorization_code",
        code,
        redirect_uri: callbackUrl,
      }).catch(() => null);
      if (!response?.ok) {
        fail("server_error", "Google did not accept the sign-in.");
        return;
      }
      const tokens = (await response.json()) as GoogleTokens;

      // Google lets people untick individual permissions.
      const granted = (tokens.scope ?? "").split(" ");
      if (!GOOGLE_FORMS_SCOPES.every((scope) => granted.includes(scope))) {
        fail("access_denied", "Both Google Forms permissions are required.");
        return;
      }
      if (granted.some((scope) => scope.includes("/auth/drive") && scope !== DRIVE_FILE_SCOPE)) {
        fail("access_denied", "This server does not accept broad Google Drive permissions.");
        return;
      }

      const mcpCode = randomToken();
      await tokenStore.put(
        "code",
        mcpCode,
        {
          clientId: pending.clientId,
          redirectUri: pending.redirectUri,
          codeChallenge: pending.codeChallenge,
          googleAccessToken: tokens.access_token,
          googleExpiresAt: Date.now() + tokens.expires_in * 1000,
          ...(tokens.refresh_token ? { googleRefreshToken: tokens.refresh_token } : {}),
        },
        Date.now() + CODE_TTL
      );
      res.redirect(clientRedirect(pending, { code: mcpCode }));
    })
  );

  // Step 4: exchange a code or refresh token for an MCP bearer token
  app.post(
    "/oauth/token",
    asyncRoute(async (req, res) => {
      res.set("Cache-Control", "no-store");
      const body = fields(req);
      const clientId = tokenRequestClientId(req);

      if (body.grant_type === "authorization_code") {
        const code = text(body.code);
        const record = code ? await tokenStore.take("code", code) : null;
        if (
          !record ||
          record.clientId !== clientId ||
          (body.redirect_uri !== undefined && body.redirect_uri !== record.redirectUri) ||
          !verifyPkceS256(text(body.code_verifier), record.codeChallenge)
        ) {
          res.status(400).json({ error: "invalid_grant" });
          return;
        }
        await issueTokens(res, { ...record, userId: randomToken(16) });
        return;
      }

      if (body.grant_type === "refresh_token") {
        const refreshToken = text(body.refresh_token);
        const found = refreshToken ? await tokenStore.get("refresh", refreshToken) : null;
        // Check the owner before consuming, so another client cannot burn the token.
        if (!found || found.clientId !== clientId) {
          res.status(400).json({ error: "invalid_grant" });
          return;
        }
        // Google asks servers not to rotate refresh tokens for Gemini, which would
        // otherwise make people reconnect. Every other client gets rotation.
        const client = await tokenStore.get("client", clientId);
        const keep = !!client && client.redirectUris.every((uri) => GOOGLE_RELAY.test(uri));
        const existing = keep ? found : await tokenStore.take("refresh", refreshToken);
        if (!existing) {
          res.status(400).json({ error: "invalid_grant" });
          return;
        }

        const response = await requestGoogleTokens({
          grant_type: "refresh_token",
          refresh_token: existing.googleRefreshToken,
        }).catch(() => null);
        if (!response?.ok) {
          if (response?.status === 400) {
            // Google revoked or expired the grant: the user must sign in again.
            await tokenStore.take("access", existing.mcpAccessToken);
            await tokenStore.take("refresh", refreshToken);
            res.status(400).json({ error: "invalid_grant" });
            return;
          }
          // An outage or a server misconfiguration must not sign the user out.
          await tokenStore.put("refresh", refreshToken, existing, Date.now() + REFRESH_TTL);
          res.status(503).json({ error: "temporarily_unavailable" });
          return;
        }

        const refreshed = (await response.json()) as GoogleTokens;
        await tokenStore.take("access", existing.mcpAccessToken);
        await issueTokens(res, {
          clientId,
          userId: existing.userId,
          googleAccessToken: refreshed.access_token,
          googleRefreshToken: refreshed.refresh_token ?? existing.googleRefreshToken,
          googleExpiresAt: Date.now() + refreshed.expires_in * 1000,
        }, keep ? refreshToken : undefined);
        return;
      }

      res.status(400).json({ error: "unsupported_grant_type" });
    })
  );
}

/**
 * Resolves an MCP bearer token to its session. There is deliberately no
 * GOOGLE_ACCESS_TOKEN fallback: over HTTP it would give every anonymous caller
 * the operator's Google account.
 */
export async function authenticate(
  req: Request,
  tokenStore: TokenStore
): Promise<{ googleAccessToken: string; userId: string } | null> {
  const match = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? "");
  return match?.[1] ? tokenStore.get("access", match[1]) : null;
}
