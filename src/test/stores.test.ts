import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { auditLog, maskUserId } from "../audit.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenCipher } from "../crypto.js";
import { FileTokenStore } from "../fileTokenStore.js";
import { FirestoreTokenStore } from "../firestoreTokenStore.js";
import { InMemoryTokenStore, TokenStore } from "../tokenStore.js";
import { fakeFirestore } from "./fakeFirestore.js";

const KEY = "ab".repeat(32);
const later = () => Date.now() + 60_000;
const access = { googleAccessToken: "ya29.google-secret", userId: "user-1" };

describe("TokenCipher", () => {
  const cipher = new TokenCipher(KEY);
  it("round-trips, with a fresh IV each time", () => {
    const a = cipher.encrypt("سر", "ctx");
    assert.equal(cipher.decrypt(a, "ctx"), "سر");
    assert.notEqual(a, cipher.encrypt("سر", "ctx"));
  });
  it("rejects tampering, another key and another context", () => {
    const sealed = cipher.encrypt("secret", "ctx");
    const parts = sealed.split(".");
    parts[3] = Buffer.from("forged").toString("base64url");
    assert.throws(() => cipher.decrypt(parts.join("."), "ctx"));
    assert.throws(() => new TokenCipher("cd".repeat(32)).decrypt(sealed, "ctx"));
    assert.throws(() => cipher.decrypt(sealed, "other"));
  });
  it("rejects missing or malformed keys", () => {
    for (const key of [undefined, "", "abc", "zz".repeat(32)]) {
      assert.throws(() => new TokenCipher(key), /64 hex/);
    }
  });
});

const stores: Array<[string, () => TokenStore]> = [
  ["InMemoryTokenStore", () => new InMemoryTokenStore()],
  ["FirestoreTokenStore", () => new FirestoreTokenStore(fakeFirestore().db, new TokenCipher(KEY))],
];
for (const [name, create] of stores) {
  describe(name, () => {
    it("stores, separates kinds, and expires records", async () => {
      const store = create();
      await store.put("access", "k", access, later());
      assert.deepEqual(await store.get("access", "k"), access);
      assert.equal(await store.get("refresh", "k"), null);
      await store.put("access", "old", access, Date.now() - 1);
      assert.equal(await store.get("access", "old"), null);
      assert.equal(await store.take("access", "old"), null);
    });
    it("lets only one of several concurrent takes win", async () => {
      const store = create();
      await store.put("access", "k", access, later());
      const results = await Promise.all([1, 2, 3].map(() => store.take("access", "k")));
      assert.equal(results.filter(Boolean).length, 1);
    });
  });
}

describe("FirestoreTokenStore at rest", () => {
  it("writes no token in the clear, and shares state between instances", async () => {
    const { db, docs } = fakeFirestore();
    await new FirestoreTokenStore(db, new TokenCipher(KEY)).put("access", "mcp-bearer", access, later());
    const raw = JSON.stringify([...docs]);
    for (const secret of ["mcp-bearer", "google-secret", "user-1"]) assert.ok(!raw.includes(secret));
    assert.ok([...docs.values()][0]!.expiresAt instanceof Date);
    const second = new FirestoreTokenStore(db, new TokenCipher(KEY));
    assert.deepEqual(await second.get("access", "mcp-bearer"), access);
  });
});

describe("FileTokenStore", () => {
  it("survives a restart, encrypted, and forgets used records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gforms-"));
    try {
      const file = join(dir, "sessions.enc");
      const first = new FileTokenStore(file, new TokenCipher(KEY));
      await first.put("access", "mcp-bearer", access, later());
      await first.put("access", "used", access, later());
      await first.take("access", "used");
      const raw = readFileSync(file, "utf8");
      for (const secret of ["mcp-bearer", "google-secret"]) assert.ok(!raw.includes(secret));

      const restarted = new FileTokenStore(file, new TokenCipher(KEY));
      assert.deepEqual(await restarted.get("access", "mcp-bearer"), access);
      assert.equal(await restarted.get("access", "used"), null);
      assert.throws(() => new FileTokenStore(file, new TokenCipher("cd".repeat(32))), /decrypted/);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe("auditLog", () => {
  it("writes one JSON line with a masked user", () => {
    const lines: string[] = [];
    auditLog(
      { tool: "get_google_form", userId: "abcdefghijklmnop", status: "ok", latencyMs: 12.6 },
      (line) => lines.push(line)
    );
    const entry = JSON.parse(lines[0]!);
    assert.equal(entry.user, "abcdef****");
    assert.equal(entry.latencyMs, 13);
    assert.ok(!Number.isNaN(Date.parse(entry.timestamp)));
    assert.equal(maskUserId("short"), "****");
  });
});
