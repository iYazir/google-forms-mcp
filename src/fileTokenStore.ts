import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { TokenCipher } from "./crypto.js";
import { InMemoryTokenStore } from "./tokenStore.js";

const CONTEXT = "file-token-store";

/** Keeps sign-ins across restarts of one local server, in a single encrypted file. */
export class FileTokenStore extends InMemoryTokenStore {
  constructor(
    private readonly path: string,
    private readonly cipher: TokenCipher
  ) {
    super();
    if (!existsSync(path)) return;
    let entries: Array<[string, { value: unknown; expiresAt: number }]>;
    try {
      entries = JSON.parse(cipher.decrypt(readFileSync(path, "utf8"), CONTEXT)) as typeof entries;
    } catch {
      throw new Error("TOKEN_STORE_FILE could not be decrypted with TOKEN_ENCRYPTION_KEY.");
    }
    for (const [key, record] of entries) this.records.set(key, record);
  }

  protected override changed(): void {
    const sealed = this.cipher.encrypt(JSON.stringify([...this.records]), CONTEXT);
    // Replace the file in one step, so a crash cannot leave it half written.
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, sealed, { mode: 0o600 });
    renameSync(temporary, this.path);
  }
}
