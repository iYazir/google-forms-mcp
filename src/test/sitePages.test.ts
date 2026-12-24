import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { createApp } from "../app.js";
import { TokenCipher } from "../crypto.js";
import { renderMarkdown } from "../sitePages.js";
import { FirestoreTokenStore } from "../firestoreTokenStore.js";
import { fakeFirestore } from "./fakeFirestore.js";

const doc = (name: string) => readFileSync(new URL(`../../docs/${name}`, import.meta.url), "utf8");
const pages = { home: doc("index.md"), privacy: doc("PRIVACY.md"), terms: doc("TERMS.md"), siteVerification: 'a"b' };

async function get(paths: string[], sitePages?: typeof pages) {
  const server = createApp({
    publicBaseUrl: "https://forms.example",
    googleClientId: "id",
    googleClientSecret: "secret",
    tokenStore: new FirestoreTokenStore(fakeFirestore().db, new TokenCipher("ab".repeat(32))),
    sitePages,
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await Promise.all(
      paths.map(async (path) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`);
        return { status: res.status, type: res.headers.get("content-type"), body: await res.text() };
      })
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

describe("site pages", () => {
  it("shows the home, privacy and terms pages, linked to each other", async () => {
    const [home, privacy, terms] = await get(["/", "/privacy", "/terms"], pages);
    for (const page of [home, privacy, terms]) {
      assert.equal(page.status, 200);
      assert.match(page.type!, /^text\/html/);
      // No Markdown is left over.
      assert.doesNotMatch(page.body, /\]\(|\*\*|`|^#|^- /m);
    }
    assert.match(home.body, /href="\/privacy"/);
    assert.match(home.body, /href="\/terms"/);
    assert.match(home.body, /content="a&#34;b"/);
    assert.match(home.body, /Why it asks for Google permissions/);
    // Google's review looks for these statements and for the app's own name.
    assert.match(privacy.body, /Limited Use/);
    assert.match(privacy.body, /covers the hosted Forms MCP service/);
    assert.match(privacy.body, /never uses data from Google Workspace APIs.*to develop, improve or train/);
    assert.match(privacy.body, /How data is protected/);
    assert.match(privacy.body, /href="https:\/\/myaccount.google.com\/connections"/);
    assert.match(terms.body, /<ol><li><strong>Use\./);
  });

  it("stays off for people who run their own copy", async () => {
    const replies = await get(["/", "/privacy", "/terms"]);
    assert.deepEqual(replies.map((r) => r.status), [404, 404, 404]);
  });

  it("escapes HTML and drops unsafe links", () => {
    assert.equal(renderMarkdown("<script>x</script>"), "<p>&#60;script&#62;x&#60;/script&#62;</p>");
    assert.doesNotMatch(renderMarkdown("[a](javascript:alert)"), /href/);
  });
});
