import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { loadGoogleClient } from "../googleClient.js";

it("loads the client from variables or from Google's file", () => {
  const expected = { googleClientId: "id", googleClientSecret: "test-secret" };
  assert.deepEqual(
    loadGoogleClient({ GOOGLE_CLIENT_ID: " id ", GOOGLE_CLIENT_SECRET: "test-secret" }),
    expected
  );
  const dir = mkdtempSync(join(tmpdir(), "gforms-"));
  try {
    const file = join(dir, "client.json");
    writeFileSync(file, JSON.stringify({ web: { client_id: "id", client_secret: "test-secret" } }));
    assert.deepEqual(loadGoogleClient({ GOOGLE_CLIENT_FILE: file }), expected);
    for (const content of ["test-secret {", '{"installed":{"client_secret":"test-secret"}}']) {
      writeFileSync(file, content);
      assert.throws(
        () => loadGoogleClient({ GOOGLE_CLIENT_FILE: file }),
        (error: Error) => !error.message.includes("test-secret")
      );
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
