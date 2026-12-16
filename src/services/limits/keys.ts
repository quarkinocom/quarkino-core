/**
 * The name of a count or a lock a module keeps (M81 T81.18).
 *
 * `<module id>:<the rest>`: the module's id first, as an idempotency key of
 * the wallet begins with it, so two modules cannot meet on one name by
 * accident. The name is stored under a prefix of this layer's own, so a module
 * cannot name a key the core keeps in the same store (a queue, a cache, a
 * stream's log) either.
 */
const KEY = /^[a-z][a-z0-9_]*:[\x21-\x7e]{1,200}$/;

export function assertLimitKey(key: string): void {
  if (typeof key !== "string" || !KEY.test(key)) {
    throw new Error(
      `"${String(key)}" is not the name of a count or a lock: write "<module id>:<what>", ` +
        "in printable ASCII without spaces, at most 200 characters after the colon.",
    );
  }
}

export const counterKey = (key: string): string => `limit:${key}`;
export const lockKey = (key: string): string => `lock:${key}`;
