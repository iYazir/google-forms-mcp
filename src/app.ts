import express, { NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { LogSink, stderrSink } from "./audit.js";
import {
  GOOGLE_FORMS_SCOPES,
  OAuthConfig,
  asyncRoute,
  authenticate,
  registerOAuthRoutes,
} from "./auth.js";
import { registerLogoRoutes } from "./logo.js";
import { buildGoogleFormsMcpServer } from "./mcpServer.js";
import { TimerFreeStore } from "./rateLimitStore.js";
import { InMemoryShortLinkStore, LinkShortener, ShortLinkStore, ShortenerProvider, isGoogleFormUrl } from "./shortLinks.js";
import { SitePages, registerSitePages } from "./sitePages.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

export interface AppConfig extends OAuthConfig {
  logSink?: LogSink;
  /** Proxies in front of the app. Cloud Run adds exactly one. */
  trustedProxies?: number;
  oauthRequestsPerMinute?: number;
  shortLinkStore?: ShortLinkStore;
  shortenerProvider?: ShortenerProvider;
  /** Contents of the file Google asks for to prove who runs this address. */
  connectedAppsFile?: string;
  /** Home, privacy and terms pages. Left out unless the operator runs a public service. */
  sitePages?: SitePages;
}

export function createApp(config: AppConfig) {
  const log = config.logSink ?? stderrSink;
  const shortLinks = config.shortLinkStore ?? new InMemoryShortLinkStore();
  const shortener = new LinkShortener({
    publicBaseUrl: config.publicBaseUrl,
    store: shortLinks,
    provider: config.shortenerProvider,
  });
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustedProxies ?? 0);

  // Browser-based MCP clients need CORS. It is safe to allow any origin here
  // because these routes use bearer tokens, never cookies.
  app.use(
    ["/mcp", "/.well-known", "/oauth/register", "/oauth/token"],
    (req: Request, res: Response, next: NextFunction) => {
      res.set({
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers":
          "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
        "Access-Control-Expose-Headers": "WWW-Authenticate",
      });
      if (req.method === "OPTIONS") {
        res.sendStatus(204);
        return;
      }
      next();
    }
  );

  app.use(
    "/oauth",
    rateLimit({
      store: new TimerFreeStore(),
      windowMs: 60_000,
      limit: config.oauthRequestsPerMinute ?? 60,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: "too_many_requests" },
    }),
    express.json({ limit: "32kb" }),
    express.urlencoded({ extended: false, limit: "32kb" })
  );
  registerOAuthRoutes(app, config, Boolean(config.sitePages));
  registerLogoRoutes(app);
  if (config.sitePages) registerSitePages(app, config.sitePages);

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", server: SERVER_NAME, version: SERVER_VERSION });
  });

  if (config.connectedAppsFile) {
    app.get("/.well-known/google-connected-apps", (_req, res) => {
      res.type("application/json").send(config.connectedAppsFile);
    });
  }

  app.get(
    "/f/:slug",
    rateLimit({ store: new TimerFreeStore(), windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false }),
    asyncRoute(async (req, res) => {
      const link = await shortLinks.get(String(req.params.slug));
      // Checked again here, so that even altered stored data cannot redirect elsewhere.
      if (!link || !isGoogleFormUrl(link.targetUrl)) {
        res.status(404).json({ error: "not_found", message: "This short link does not exist." });
        return;
      }
      res.status(302).set({ Location: link.targetUrl, "Cache-Control": "public, max-age=300" }).end();
    })
  );

  app.post(
    "/mcp",
    // Authenticate before parsing, so anonymous callers cannot submit large bodies.
    asyncRoute(async (req, res) => {
      const session = await authenticate(req, config.tokenStore);
      if (!session) {
        const problem = req.headers.authorization ? 'error="invalid_token", ' : "";
        res
          .status(401)
          .set(
            "WWW-Authenticate",
            `Bearer ${problem}resource_metadata="${config.publicBaseUrl}/.well-known/oauth-protected-resource/mcp", scope="${GOOGLE_FORMS_SCOPES.join(" ")}"`
          )
          .json({ error: "unauthorized", message: "Sign in to access Google Forms." });
        return;
      }

      await new Promise<void>((resolve, reject) =>
        express.json({ limit: "2mb" })(req, res, (error?: unknown) =>
          error ? reject(error) : resolve()
        )
      );

      const server = buildGoogleFormsMcpServer(session.googleAccessToken, {
        userId: session.userId,
        logSink: log,
        publicBaseUrl: config.publicBaseUrl,
        shortener,
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        // Each call has one answer, and plain JSON also passes proxies that buffer streams.
        enableJsonResponse: true,
      });
      res.on("close", () => {
        transport.close().catch(() => undefined);
        server.close().catch(() => undefined);
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    })
  );

  // Stateless server: there is no standalone SSE stream or session to delete.
  app.all("/mcp", (_req, res) => {
    res.status(405).set("Allow", "POST").json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    });
  });

  app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    const status = Number((error as { status?: number })?.status);
    const isClientError = status >= 400 && status < 500;
    if (!isClientError) {
      // Only the error's class is logged: messages can contain request data.
      log(
        JSON.stringify({
          severity: "ERROR",
          type: "request_error",
          timestamp: new Date().toISOString(),
          path: req.path,
          errorCode: error instanceof Error ? error.name : "unknown",
        })
      );
    }
    if (res.headersSent) {
      next(error);
      return;
    }
    res
      .status(isClientError ? status : 500)
      .json({ error: isClientError ? "invalid_request" : "internal_error" });
  });

  return app;
}
