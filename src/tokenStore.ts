export interface AuthRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
}

/** Every kind of OAuth record. All of them must be shared for Cloud Run to scale out. */
export interface OAuthRecords {
  client: { redirectUris: string[]; clientName: string };
  consent: AuthRequest & { browserBinding: string };
  pending: AuthRequest & { browserBinding: string };
  code: AuthRequest & {
    googleAccessToken: string;
    googleRefreshToken?: string;
    googleExpiresAt: number;
  };
  access: { googleAccessToken: string; userId: string };
  refresh: {
    clientId: string;
    userId: string;
    googleRefreshToken: string;
    /** Access token issued alongside, so that rotation can revoke it. */
    mcpAccessToken: string;
  };
}

export type RecordKind = keyof OAuthRecords;

export interface TokenStore {
  put<K extends RecordKind>(
    kind: K,
    key: string,
    value: OAuthRecords[K],
    expiresAt: number
  ): Promise<void>;
  /** Returns null when the record is missing or expired. */
  get<K extends RecordKind>(kind: K, key: string): Promise<OAuthRecords[K] | null>;
  /** Atomically reads and deletes, so a single-use record is only ever honoured once. */
  take<K extends RecordKind>(kind: K, key: string): Promise<OAuthRecords[K] | null>;
}

/** For local development and single-instance use. Nothing is written to disk. */
export class InMemoryTokenStore implements TokenStore {
  protected readonly records = new Map<string, { value: unknown; expiresAt: number }>();
  private nextSweep = 0;

  async put<K extends RecordKind>(
    kind: K,
    key: string,
    value: OAuthRecords[K],
    expiresAt: number
  ): Promise<void> {
    this.sweep();
    this.records.set(`${kind}:${key}`, { value, expiresAt });
    this.changed();
  }

  async get<K extends RecordKind>(kind: K, key: string) {
    const record = this.records.get(`${kind}:${key}`);
    if (!record || record.expiresAt <= Date.now()) return null;
    return record.value as OAuthRecords[K];
  }

  async take<K extends RecordKind>(kind: K, key: string) {
    const value = await this.get(kind, key);
    // Map.delete reports whether this caller won the race.
    if (!this.records.delete(`${kind}:${key}`)) return null;
    this.changed();
    return value;
  }

  /** Lets a subclass persist the records. */
  protected changed(): void {}

  private sweep() {
    const now = Date.now();
    if (now < this.nextSweep) return;
    this.nextSweep = now + 60_000;
    for (const [key, record] of this.records) {
      if (record.expiresAt <= now) this.records.delete(key);
    }
  }
}
