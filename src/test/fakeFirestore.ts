import type { Firestore } from "@google-cloud/firestore";

/** Just the calls the Firestore stores make. Transactions run one at a time. */
export function fakeFirestore() {
  const docs = new Map<string, Record<string, unknown>>();
  let queue: Promise<unknown> = Promise.resolve();
  const snapshot = (id: string) => ({ exists: docs.has(id), data: () => docs.get(id) });
  const db = {
    collection: () => ({
      doc: (id: string) => ({
        id,
        set: async (value: Record<string, unknown>) => void docs.set(id, value),
        create: async (value: Record<string, unknown>) => {
          if (docs.has(id)) throw Object.assign(new Error("exists"), { code: 6 });
          docs.set(id, value);
        },
        get: async () => snapshot(id),
      }),
    }),
    runTransaction: (run: (tx: unknown) => Promise<unknown>) => {
      const result = queue.then(() =>
        run({
          get: async (ref: { id: string }) => snapshot(ref.id),
          delete: (ref: { id: string }) => {
            // Snapshots are immutable in Firestore: delete once the read is done.
            queueMicrotask(() => docs.delete(ref.id));
          },
        })
      );
      queue = result.then(() => undefined, () => undefined).then(() => new Promise(setImmediate));
      return result;
    },
  };
  return { db: db as unknown as Firestore, docs };
}
