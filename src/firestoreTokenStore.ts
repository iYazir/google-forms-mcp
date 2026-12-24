import type { Firestore } from "@google-cloud/firestore";
import { TokenCipher, sha256Hex } from "./crypto.js";
import type { OAuthRecords, RecordKind, TokenStore } from "./tokenStore.js";

export const FIRESTORE_COLLECTION = "oauth_records";

interface StoredDocument {
  payload: string;
  /** A Date, so that a Firestore TTL policy on this field can purge old records. */
  expiresAt: Date;
}

/**
 * Document IDs are SHA-256 hashes of the token, and payloads are encrypted, so
 * reading the database reveals neither MCP bearer tokens nor Google tokens.
 */
export class FirestoreTokenStore implements TokenStore {
  constructor(
    private readonly db: Firestore,
    private readonly cipher: TokenCipher
  ) {}

  async put<K extends RecordKind>(
    kind: K,
    key: string,
    value: OAuthRecords[K],
    expiresAt: number
  ): Promise<void> {
    const id = this.id(kind, key);
    const document: StoredDocument = {
      payload: this.cipher.encrypt(JSON.stringify({ value, expiresAt }), id),
      expiresAt: new Date(expiresAt),
    };
    await this.db.collection(FIRESTORE_COLLECTION).doc(id).set(document);
  }

  async get<K extends RecordKind>(kind: K, key: string) {
    const id = this.id(kind, key);
    const snapshot = await this.db.collection(FIRESTORE_COLLECTION).doc(id).get();
    return this.open<K>(id, snapshot.data() as StoredDocument | undefined);
  }

  async take<K extends RecordKind>(kind: K, key: string) {
    const id = this.id(kind, key);
    const ref = this.db.collection(FIRESTORE_COLLECTION).doc(id);
    const document = await this.db.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists) return undefined;
      tx.delete(ref);
      return snapshot.data() as StoredDocument;
    });
    return this.open<K>(id, document);
  }

  private id(kind: RecordKind, key: string): string {
    return `${kind}_${sha256Hex(key)}`;
  }

  private open<K extends RecordKind>(
    id: string,
    document: StoredDocument | undefined
  ): OAuthRecords[K] | null {
    if (!document) return null;
    const { value, expiresAt } = JSON.parse(
      this.cipher.decrypt(document.payload, id)
    ) as { value: OAuthRecords[K]; expiresAt: number };
    return expiresAt > Date.now() ? value : null;
  }
}
