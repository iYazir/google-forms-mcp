import { TokenCipher, sha256Hex } from "./crypto.js";
import type { ShortLink, ShortLinkStore } from "./shortLinks.js";
import type { OAuthRecords, RecordKind, TokenStore } from "./tokenStore.js";

/** The SQL interface of a Cloudflare Durable Object. Calls are synchronous. */
export interface SqlDatabase {
  exec(query: string, ...values: Array<string | number>): { toArray(): Array<Record<string, unknown>> };
}

const SWEEP_EVERY_MS = 60 * 60_000;

/**
 * As in Firestore, IDs are SHA-256 hashes of the token and payloads are
 * encrypted, so reading the database reveals no tokens.
 */
export class SqlTokenStore implements TokenStore {
  private nextSweep = 0;

  constructor(
    private readonly db: SqlDatabase,
    private readonly cipher: TokenCipher
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS oauth_records (id TEXT PRIMARY KEY, payload TEXT NOT NULL, expires_at INTEGER NOT NULL)"
    );
    db.exec("CREATE INDEX IF NOT EXISTS oauth_records_expiry ON oauth_records (expires_at)");
  }

  async put<K extends RecordKind>(kind: K, key: string, value: OAuthRecords[K], expiresAt: number) {
    this.sweep();
    const id = this.id(kind, key);
    this.db.exec(
      "INSERT OR REPLACE INTO oauth_records (id, payload, expires_at) VALUES (?, ?, ?)",
      id,
      this.cipher.encrypt(JSON.stringify({ value, expiresAt }), id),
      expiresAt
    );
  }

  async get<K extends RecordKind>(kind: K, key: string) {
    const id = this.id(kind, key);
    return this.open<K>(id, this.db.exec("SELECT payload FROM oauth_records WHERE id = ?", id).toArray());
  }

  async take<K extends RecordKind>(kind: K, key: string) {
    const id = this.id(kind, key);
    // One statement, so a single-use record is only ever honoured once.
    return this.open<K>(
      id,
      this.db.exec("DELETE FROM oauth_records WHERE id = ? RETURNING payload", id).toArray()
    );
  }

  private id(kind: RecordKind, key: string) {
    return `${kind}_${sha256Hex(key)}`;
  }

  private open<K extends RecordKind>(id: string, rows: Array<Record<string, unknown>>) {
    const row = rows[0];
    if (!row) return null;
    // The expiry inside the encrypted payload decides: the column could be altered.
    const { value, expiresAt } = JSON.parse(this.cipher.decrypt(String(row.payload), id)) as {
      value: OAuthRecords[K];
      expiresAt: number;
    };
    return expiresAt > Date.now() ? value : null;
  }

  private sweep() {
    const now = Date.now();
    if (now < this.nextSweep) return;
    this.nextSweep = now + SWEEP_EVERY_MS;
    this.db.exec("DELETE FROM oauth_records WHERE expires_at <= ?", now);
  }
}

export class SqlShortLinkStore implements ShortLinkStore {
  constructor(private readonly db: SqlDatabase) {
    db.exec("CREATE TABLE IF NOT EXISTS short_links (slug TEXT PRIMARY KEY, link TEXT NOT NULL)");
  }

  async create(link: ShortLink) {
    const added = this.db
      .exec(
        "INSERT INTO short_links (slug, link) VALUES (?, ?) ON CONFLICT (slug) DO NOTHING RETURNING slug",
        link.slug,
        JSON.stringify(link)
      )
      .toArray();
    return added.length === 1;
  }

  async get(slug: string) {
    const row = this.db.exec("SELECT link FROM short_links WHERE slug = ?", slug).toArray()[0];
    return row ? (JSON.parse(String(row.link)) as ShortLink) : null;
  }
}
