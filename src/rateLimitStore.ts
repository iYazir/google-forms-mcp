import type { ClientRateLimitInfo, Options, Store } from "express-rate-limit";

/**
 * Counts requests like the library's own store, but without its repeating timer.
 * On Cloudflare a pending timer keeps the server in memory, which uses up the
 * free allowance and delays new versions. Old entries go when a request arrives.
 */
export class TimerFreeStore implements Store {
  readonly localKeys = true;
  private windowMs = 60_000;
  private nextSweep = 0;
  private readonly hits = new Map<string, { totalHits: number; resetTime: Date }>();

  init(options: Options) {
    this.windowMs = options.windowMs;
  }

  increment(key: string): ClientRateLimitInfo {
    const now = Date.now();
    if (now >= this.nextSweep) {
      this.nextSweep = now + this.windowMs;
      for (const [other, entry] of this.hits) {
        if (entry.resetTime.getTime() <= now) this.hits.delete(other);
      }
    }
    let entry = this.hits.get(key);
    if (!entry || entry.resetTime.getTime() <= now) {
      entry = { totalHits: 0, resetTime: new Date(now + this.windowMs) };
      this.hits.set(key, entry);
    }
    entry.totalHits += 1;
    return { ...entry };
  }

  decrement(key: string) {
    const entry = this.hits.get(key);
    if (entry && entry.totalHits > 0) entry.totalHits -= 1;
  }

  resetKey(key: string) {
    this.hits.delete(key);
  }
}
