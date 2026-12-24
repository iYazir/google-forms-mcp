import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TokenCipher } from "../crypto.js";
import { SqlDatabase, SqlShortLinkStore, SqlTokenStore } from "../sqlStores.js";

// node:sqlite stands in for Cloudflare's database. Node 20 does not have it.
const sqlite: any = await import("node:sqlite" as string).catch(() => null);

function database(): SqlDatabase {
  const db = new sqlite.DatabaseSync(":memory:");
  return { exec: (query, ...values) => ({ toArray: ((rows) => () => rows)(db.prepare(query).all(...values)) }) };
}
const cipher = new TokenCipher("ab".repeat(32));
const access = { googleAccessToken: "secret-token", userId: "u" };
const soon = () => Date.now() + 60_000;

describe("SQL stores", { skip: !sqlite }, () => {
  it("keeps records encrypted, under hashed IDs", async () => {
    const db = database();
    const store = new SqlTokenStore(db, cipher);
    await store.put("access", "my-key", access, soon());
    assert.deepEqual(await store.get("access", "my-key"), access);
    assert.equal(await store.get("refresh", "my-key"), null);
    const raw = JSON.stringify(db.exec("SELECT * FROM oauth_records").toArray());
    assert.doesNotMatch(raw, /secret-token|my-key/);
  });

  it("honours a single-use record once", async () => {
    const store = new SqlTokenStore(database(), cipher);
    await store.put("access", "k", access, soon());
    const taken = await Promise.all([store.take("access", "k"), store.take("access", "k")]);
    assert.equal(taken.filter(Boolean).length, 1);
  });

  it("ignores expired records, even if the column was changed, and deletes them", async () => {
    const db = database();
    const store = new SqlTokenStore(db, cipher);
    await store.put("access", "old", access, Date.now() - 1);
    db.exec("UPDATE oauth_records SET expires_at = ?", soon());
    assert.equal(await store.get("access", "old"), null);
    db.exec("UPDATE oauth_records SET expires_at = 1");
    await new SqlTokenStore(db, cipher).put("access", "new", access, soon());
    assert.equal(db.exec("SELECT id FROM oauth_records").toArray().length, 1);
  });

  it("never replaces a short link", async () => {
    const store = new SqlShortLinkStore(database());
    const link = { slug: "abc", targetUrl: "https://forms.gle/a", createdAt: "now" };
    assert.equal(await store.create(link), true);
    assert.equal(await store.create({ ...link, targetUrl: "https://forms.gle/b" }), false);
    assert.deepEqual(await store.get("abc"), link);
    assert.equal(await store.get("none"), null);
  });
});
