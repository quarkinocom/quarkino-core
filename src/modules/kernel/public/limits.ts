/**
 * A count and a lock, as a module sees them (M81 T81.18).
 *
 * "Fifteen messages a minute for this person" is `limitsApi.hit`, and "one
 * answer at a time for this person" is `limitsApi.withLock`, or `acquire` where
 * a job goes on after the request. Both are kept in the instance's Redis, so
 * every API process and the worker see the same count and the same lock.
 *
 * 🔒 **Neither makes something happen once.** A count is a fixed window, which
 * lets twice the limit through across its edge. A lock keeps two things from
 * starting; it has a lifetime, it is one Redis, and a holder that outlived its
 * lifetime is not stopped. Money hangs on the wallet's idempotency key and a
 * row on its unique index, never on these (`docs/limits.md`).
 */
import { hit, type LimitResult, type LimitRule } from "../../../services/limits/limits.js";
import { locks, type LockHandle, type LockOptions } from "../../../services/limits/lock.js";

export { tooManyRequests } from "../../../services/limits/limits.js";
export { LockBusyError } from "../../../services/limits/lock.js";
export type { LimitResult, LimitRule, LockHandle, LockOptions };

export interface LimitsApi {
  /** Count one, and say whether it is within the limit. Keys begin with the module's id. */
  hit(key: string, rule: LimitRule): Promise<LimitResult>;
  /** Run `work` while holding `key`; refuse at once (`LockBusyError`) when somebody holds it. */
  withLock<T>(key: string, options: LockOptions, work: () => Promise<T>): Promise<T>;
  /** For work that outlives a request: a lock a job takes over, extends and releases. */
  acquire(key: string, options: LockOptions): Promise<LockHandle | null>;
  /** The handle of a lock acquired elsewhere, from the token its holder was given. */
  resume(key: string, token: string): LockHandle;
}

export const limitsApi: LimitsApi = Object.freeze({
  hit,
  withLock: <T>(key: string, options: LockOptions, work: () => Promise<T>) =>
    locks.withLock(key, options, work),
  acquire: (key: string, options: LockOptions) => locks.acquire(key, options),
  resume: (key: string, token: string) => locks.resume(key, token),
});
