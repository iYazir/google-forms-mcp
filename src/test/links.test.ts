import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it, mock } from "node:test";
import {
  FirestoreShortLinkStore,
  InMemoryShortLinkStore,
  LinkShortener,
  isGoogleFormUrl,
  shortenerProvider,
} from "../shortLinks.js";
import { verifyFormLink } from "../verifyLink.js";
import { fakeFirestore } from "./fakeFirestore.js";

const BASE = "https://forms.example";
const FORM = "https://docs.google.com/forms/d/e/ABC/viewform";
const BAD_URLS = [
  "https://evil.example/forms/x",
  "http://docs.google.com/forms/d/e/ABC/viewform",
  "https://docs.google.com/document/d/x",
  "https://docs.google.com/forms/../document/d/x",
  "https://docs.google.com.evil.example/forms/x",
  "https://docs.google.com@evil.example/forms/x",
  "https://user:pass@docs.google.com/forms/x",
  "https://docs.google.com:8443/forms/x",
  "https://forms.gle/",
  "http://127.0.0.1/forms/x",
  "http://169.254.169.254/latest/meta-data",
  "https://[::1]/forms/x",
  "javascript:alert(1)",
  "file:///etc/passwd",
  "not a url",
];
const shortener = (options: object = {}) =>
  new LinkShortener({ publicBaseUrl: BASE, store: new InMemoryShortLinkStore(), ...options });
/** Answers requests from a table, and records which addresses were asked for. */
function mockWeb(pages: Record<string, () => Response>) {
  const asked: string[] = [];
  mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    const page = pages[url];
    if (!page) throw new TypeError("fetch failed");
    return page();
  });
  return asked;
}
const redirect = (location: string) => () => new Response(null, { status: 302, headers: { location } });
const html = (title: string, body: string, status = 200) => () =>
  new Response(`<html><head><title>${title}</title></head><body>${body}</body></html>`, { status });
const OPEN = "<script>var FB_PUBLIC_LOAD_DATA_ = [];</script>";
afterEach(() => mock.restoreAll());

describe("short links", () => {
  const stores = {
    memory: () => new InMemoryShortLinkStore(),
    Firestore: () => new FirestoreShortLinkStore(fakeFirestore().db),
  };
  for (const [name, store] of Object.entries(stores)) {
    it(`creates links and refuses a taken slug (${name})`, async () => {
      const links = shortener({ store: store() });
      const made = await links.shorten(FORM);
      assert.match(made.slug!, /^[0-9A-Za-z]{6}$/);
      assert.equal(made.shortUrl, `${BASE}/f/${made.slug}`);
      assert.deepEqual(await links.resolveOwn(made.shortUrl), { targetUrl: FORM });
      assert.equal((await links.shorten(FORM, "my-form_1")).shortUrl, `${BASE}/f/my-form_1`);
      await assert.rejects(links.shorten("https://forms.gle/other", "my-form_1"), /already taken/);
      assert.deepEqual(await links.resolveOwn(`${BASE}/f/my-form_1`), { targetUrl: FORM });
    });
  }
  it("lets only one of two simultaneous requests take a slug", async () => {
    const links = shortener();
    const results = await Promise.allSettled([links.shorten(FORM, "same"), links.shorten(FORM, "same")]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  });
  it("rejects invalid slugs", async () => {
    for (const slug of ["", "ab", "a".repeat(41), "a/b", "a b", "عربي", "../x"]) {
      await assert.rejects(shortener().shorten(FORM, slug), /3 to 40/, slug);
    }
  });
  it("accepts only Google Forms addresses", async () => {
    for (const url of BAD_URLS) {
      assert.equal(isGoogleFormUrl(url), false, url);
      await assert.rejects(shortener().shorten(url), /can be shortened/, url);
    }
    assert.ok(isGoogleFormUrl(FORM) && isGoogleFormUrl("https://forms.gle/abc"));
  });
  it("keeps links across restarts when given a file", async () => {
    const folder = mkdtempSync(join(tmpdir(), "links-"));
    try {
      const path = join(folder, "links.json");
      await shortener({ store: new InMemoryShortLinkStore(path) }).shorten(FORM, "kept");
      assert.equal((await new InMemoryShortLinkStore(path).get("kept"))!.targetUrl, FORM);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
  it("uses an outside service when set, and falls back when it fails", async () => {
    const api = `https://is.gd/create.php?format=simple&url=${encodeURIComponent(FORM)}`;
    mockWeb({ [api]: () => new Response("https://is.gd/abc") });
    const links = shortener({ provider: "isgd" });
    assert.equal((await links.shorten(FORM)).shortUrl, "https://is.gd/abc");
    assert.equal((await links.shorten(FORM, "mine")).shortUrl, `${BASE}/f/mine`);
    mock.restoreAll();
    for (const reply of ["https://evil.example/x", "Error: busy"]) {
      mockWeb({ [api]: () => new Response(reply) });
      assert.ok((await links.shorten(FORM)).shortUrl.startsWith(`${BASE}/f/`));
      mock.restoreAll();
    }
    mockWeb({});
    assert.ok((await links.shorten(FORM)).shortUrl.startsWith(`${BASE}/f/`));
  });
  it("warns that a localhost link cannot be shared", async () => {
    assert.match((await shortener({ publicBaseUrl: "http://localhost:8080" }).shorten(FORM)).note!, /only on this computer/);
  });
  it("says so when no short link is possible over stdio", async () => {
    await assert.rejects(shortener({ publicBaseUrl: undefined }).shorten(FORM), /remote \(HTTP\) server/);
    assert.throws(() => shortenerProvider({ SHORTENER_PROVIDER: "bitly" }), /must be one of/);
  });
});

describe("verifyFormLink", () => {
  it("never requests an address outside Google Forms", async () => {
    const asked = mockWeb({});
    for (const url of BAD_URLS) await assert.rejects(verifyFormLink(url, shortener()), /can be checked/, url);
    assert.deepEqual(asked, []);
  });
  it("stops at a redirect that leaves Google Forms", async () => {
    const asked = mockWeb({ "https://forms.gle/x": redirect("http://169.254.169.254/latest") });
    await assert.rejects(verifyFormLink("https://forms.gle/x"), /leads away/);
    assert.deepEqual(asked, ["https://forms.gle/x"]);
  });
  it("follows a short link to an open form", async () => {
    mockWeb({
      "https://forms.gle/x": redirect(`${FORM}?usp=send_form`),
      [`${FORM}?usp=send_form`]: html("تجربة &amp; &quot;LensScan&quot; &#39;1&#39;", OPEN),
    });
    assert.deepEqual(await verifyFormLink("https://forms.gle/x"), {
      ok: true,
      statusCode: 200,
      formTitle: `تجربة & "LensScan" '1'`,
      isPublic: true,
      acceptingResponses: true,
      inputUrl: "https://forms.gle/x",
      finalUrl: `${FORM}?usp=send_form`,
    });
  });
  it("resolves its own links without requesting itself", async () => {
    const links = shortener();
    const { shortUrl } = await links.shorten(FORM);
    const asked = mockWeb({ [FORM]: html("T", OPEN) });
    assert.equal((await verifyFormLink(shortUrl, links)).ok, true);
    assert.deepEqual(asked, [FORM]);
    const missing = await verifyFormLink(`${BASE}/f/nothing`, links);
    assert.deepEqual([missing.ok, missing.statusCode], [false, 404]);
  });
  it("detects closed, private and missing forms", async () => {
    const closed = FORM.replace("viewform", "closedform");
    const check = async (pages: Record<string, () => Response>) => {
      mockWeb(pages);
      const { ok, isPublic, acceptingResponses, statusCode } = await verifyFormLink(FORM);
      mock.restoreAll();
      return [ok, isPublic, acceptingResponses, statusCode];
    };
    assert.deepEqual(await check({ [FORM]: redirect(closed), [closed]: html("T", "") }), [false, true, false, 200]);
    assert.deepEqual(
      await check({ [FORM]: html("T", "The form T is no longer accepting responses.") }),
      [false, true, false, 200]
    );
    assert.deepEqual(await check({ [FORM]: html("T", "You need permission") }), [false, false, false, 200]);
    assert.deepEqual(await check({ [FORM]: redirect("https://accounts.google.com/x") }), [false, false, false, 302]);
    assert.deepEqual(await check({ [FORM]: html("T", "", 404) }), [false, false, false, 404]);
    assert.deepEqual(await check({ [FORM]: html("T", "Something else") }), [false, false, false, 200]);
  });
  it("gives up after five redirects", async () => {
    const asked = mockWeb({ [FORM]: redirect(FORM) });
    await assert.rejects(verifyFormLink(FORM), /too many/);
    assert.equal(asked.length, 6);
  });
});
