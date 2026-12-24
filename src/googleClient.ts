import { readFileSync } from "node:fs";

export interface GoogleClient {
  googleClientId: string;
  googleClientSecret: string;
}

/**
 * Reads the JSON file that Google Cloud offers for a web client when
 * GOOGLE_CLIENT_FILE is set, and the two separate variables otherwise.
 * Errors never quote the file, because it holds the client secret.
 */
export function loadGoogleClient(env: NodeJS.ProcessEnv): GoogleClient {
  const file = env.GOOGLE_CLIENT_FILE?.trim();
  if (!file) {
    return {
      googleClientId: env.GOOGLE_CLIENT_ID?.trim() ?? "",
      googleClientSecret: env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
    };
  }
  let web: { client_id?: unknown; client_secret?: unknown } | undefined;
  try {
    web = (JSON.parse(readFileSync(file, "utf8")) as { web?: typeof web }).web;
  } catch {
    throw new Error("GOOGLE_CLIENT_FILE could not be read as JSON.");
  }
  if (typeof web?.client_id !== "string" || typeof web.client_secret !== "string") {
    throw new Error("GOOGLE_CLIENT_FILE is not a Google web client file.");
  }
  return { googleClientId: web.client_id, googleClientSecret: web.client_secret };
}
