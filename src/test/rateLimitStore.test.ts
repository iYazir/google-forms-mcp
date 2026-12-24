import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import type { Options } from "express-rate-limit";
import { createApp } from "../app.js";
import { TokenCipher } from "../crypto.js";
import { FirestoreTokenStore } from "../firestoreTokenStore.js";
import { TimerFreeStore } from "../rateLimitStore.js";
import { fakeFirestore } from "./fakeFirestore.js";

describe("timer-free rate limit store", () => {
  afterEach(() => mock.timers.reset());

  it("counts each caller, starts again after the window, and forgets old callers", () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const store = new TimerFreeStore();
    store.init({ windowMs: 1000 } as Options);
    assert.equal(store.increment("a").totalHits, 1);
    assert.equal(store.increment("a").totalHits, 2);
    assert.equal(store.increment("b").totalHits, 1);
    mock.timers.tick(1000);
    assert.equal(store.increment("a").totalHits, 1);
    assert.equal((store as any).hits.size, 1);
  });

  it("leaves the server without repeating timers", () => {
    const timer = mock.method(globalThis, "setInterval");
    createApp({
      publicBaseUrl: "https://forms.example",
      googleClientId: "id",
      googleClientSecret: "secret",
      tokenStore: new FirestoreTokenStore(fakeFirestore().db, new TokenCipher("ab".repeat(32))),
    });
    assert.equal(timer.mock.callCount(), 0);
    timer.mock.restore();
  });
});
