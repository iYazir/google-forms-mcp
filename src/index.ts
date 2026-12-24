import { createApp } from "./app.js";
import { TokenCipher } from "./crypto.js";
import { FileTokenStore } from "./fileTokenStore.js";
import { loadGoogleClient } from "./googleClient.js";
import { FirestoreShortLinkStore, InMemoryShortLinkStore, ShortLinkStore, shortenerProvider } from "./shortLinks.js";
import { InMemoryTokenStore, TokenStore } from "./tokenStore.js";

const PORT = Number(process.env.PORT ?? 8080);
const onCloudRun = Boolean(process.env.K_SERVICE);
const hosted = onCloudRun || Boolean(process.env.RENDER);

async function createStores(): Promise<{ tokenStore: TokenStore; shortLinkStore: ShortLinkStore }> {
  if (process.env.FIRESTORE_ENABLED !== "true") {
    const file = process.env.TOKEN_STORE_FILE?.trim();
    if (file) {
      return {
        tokenStore: new FileTokenStore(file, new TokenCipher(process.env.TOKEN_ENCRYPTION_KEY?.trim())),
        shortLinkStore: new InMemoryShortLinkStore(`${file}.links.json`),
      };
    }
    if (hosted) {
      console.error(
        "WARNING: FIRESTORE_ENABLED is not true. Sign-ins and short links are lost on restart and break with more than one instance."
      );
    }
    return { tokenStore: new InMemoryTokenStore(), shortLinkStore: new InMemoryShortLinkStore() };
  }
  const cipher = new TokenCipher(process.env.TOKEN_ENCRYPTION_KEY?.trim());
  // Loaded on demand so that local use does not pay for the Firestore client.
  const [{ Firestore }, { FirestoreTokenStore }] = await Promise.all([
    import("@google-cloud/firestore"),
    import("./firestoreTokenStore.js"),
  ]);
  const db = new Firestore({ preferRest: true });
  return {
    tokenStore: new FirestoreTokenStore(db, cipher),
    shortLinkStore: new FirestoreShortLinkStore(db),
  };
}

async function main() {
  const publicBaseUrl = (
    process.env.PUBLIC_BASE_URL ??
    process.env.RENDER_EXTERNAL_URL ??
    `http://localhost:${PORT}`
  ).replace(/\/+$/, "");
  const { googleClientId, googleClientSecret } = loadGoogleClient(process.env);

  if (hosted && !publicBaseUrl.startsWith("https://")) {
    throw new Error("PUBLIC_BASE_URL must be the service's https:// URL.");
  }
  if (!googleClientId || !googleClientSecret) {
    const message = "Set GOOGLE_CLIENT_FILE, or GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, for sign-in.";
    if (hosted) throw new Error(message);
    console.error(`WARNING: ${message}`);
  }

  const app = createApp({
    publicBaseUrl,
    googleClientId,
    googleClientSecret,
    ...(await createStores()),
    shortenerProvider: shortenerProvider(process.env),
    connectedAppsFile: process.env.GOOGLE_CONNECTED_APPS_FILE?.trim(),
    trustedProxies: Number(process.env.TRUSTED_PROXIES || (hosted ? 1 : 0)),
  });
  // Locally, listen on loopback only.
  const server = app.listen(PORT, hosted ? "0.0.0.0" : (process.env.HOST || "127.0.0.1"), () => {
    console.error(`google-forms-mcp (HTTP) listening on ${publicBaseUrl}/mcp`);
  });
  process.on("SIGTERM", () => server.close(() => process.exit(0)));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Startup failed.");
  process.exit(1);
});
