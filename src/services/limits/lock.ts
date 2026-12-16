import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import { logger } from "../../lib/logger.js";
import { createRedisConnection } from "../../lib/queue/connection.js";
import { ConflictError, ServiceUnavailableError } from "../../utils/app-error.js";
import { assertLimitKey, lockKey } from "./keys.js";

/**
 * A lock a module takes: "one of these at a time for this person" (M81
 * T81.18).
 *
 * ## What it is
 *
 * The single-instance lock of the Redis documentation
 * (https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/,
 * "Correct implementation with a single instance"): `SET key token NX PX ttl`
 * takes it, and it is given up or extended by a script that first compares the
 * token. The token is why. A holder whose lifetime ran out while it was still
 * working would, with a plain `DEL`, delete the lock of whoever took it next.
 *
 * A lock always has a lifetime. A holder that died frees it by not being
 * there, and nobody has to notice.
 *
 * ## What it is NOT
 *
 * It keeps two things from STARTING. It does not make something happen once.
 *
 * - **The lifetime is a guess about how long the work takes.** A holder that
 *   is slower than its lifetime (a stalled provider, a paused process, a
 *   machine that slept) goes on working after the lock is somebody else's, and
 *   nothing tells it. `extend` answering `false` is the only notice, and only
 *   to a holder that asks.
 * - **It is one Redis.** A lock taken a moment before the store failed over or
 *   restarted without its last second may be gone, and taken again, while its
 *   first holder still works. The store's clock is the wall clock: a jump can
 *   end a lifetime early.
 * - **It carries no fencing token.** Kleppmann's argument
 *   (https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)
 *   is that a lock is safe for correctness only where the thing it protects
 *   refuses a holder that is out of date, by a number that grows with each
 *   grant; the Redis documentation's own disclaimer now says the same. Nothing
 *   here issues such a number, and a random token cannot be compared for age.
 *
 * So this is his "efficiency" lock, which is the one a single Redis is good
 * for: it saves doing a thing twice, and when it fails the cost is the thing
 * done twice. **Money never hangs on it.** A charge happens once because of
 * the wallet's idempotency key, and a row is written once because of a unique
 * index; the lock in front of either only saves the refused attempt its work.
 * Redlock (five stores and a majority) is not offered: it buys no fencing, and
 * it is heavier than what an efficiency lock is worth.
 */

/**
 * Somebody holds the key. A module turns it into a 409 under a key of its own;
 * one that does not is answered 409 `limits.busy`, not a 500.
 */
export class LockBusyError extends ConflictError {
  public readonly lock: string;

  constructor(key: string, init: { messageKey: string }) {
    super(init);
    this.lock = key;
  }
}

export interface LockOptions {
  /** How long the lock lasts if nobody releases or extends it. */
  readonly ttlMs: number;
}

export interface LockHandle {
  /** What proves the lock is this holder's. Handed to a job that takes the lock over. */
  readonly token: string;
  /**
   * Make the lock last `ttlMs` from now. `false`: it is no longer this
   * holder's (it ran out, and may be somebody else's), or the store could not
   * be asked. Either way the holder must not assume it still has it.
   */
  extend(ttlMs: number): Promise<boolean>;
  /** Give it up. Leaves alone a lock that is no longer this holder's. Never throws. */
  release(): Promise<void>;
}

/** A day. A lifetime longer than this is a lock nobody expects to end. */
export const MAX_LOCK_TTL_MS = 24 * 60 * 60 * 1000;

/** KEYS: the lock. ARGV: the token. Deletes only what this token took. */
const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** KEYS: the lock. ARGV: the token, the lifetime in ms. Extends only what this token took. */
const EXTEND_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`;

type WithLockScripts = Redis & {
  limitsRelease(key: string, token: string): Promise<number>;
  limitsExtend(key: string, token: string, ttlMs: number): Promise<number>;
};

/** How long a command may take before the store is called unreachable. */
const COMMAND_TIMEOUT_MS = 1_500;

const prepared = new WeakSet<Redis>();

function prepare(redis: Redis): WithLockScripts {
  if (!prepared.has(redis)) {
    redis.defineCommand("limitsRelease", { numberOfKeys: 1, lua: RELEASE_SCRIPT });
    redis.defineCommand("limitsExtend", { numberOfKeys: 1, lua: EXTEND_SCRIPT });
    prepared.add(redis);
  }
  return redis as WithLockScripts;
}

let client: Redis | null | undefined;
let replaced: Redis | undefined;

function ownRedis(): Redis | null {
  if (replaced) return replaced;
  if (client === undefined) {
    try {
      client = createRedisConnection();
      client.on("error", () => {});
    } catch {
      client = null;
    }
  }
  return client;
}

/** Test seam: the store the process's locks are kept in (`null` puts its own back). */
export function setLockRedisForTests(next: Redis | null): void {
  replaced = next ?? undefined;
}

/** The store did not answer: it is down, or slower than a request may wait for. */
class LockStoreError extends Error {
  constructor(cause: unknown) {
    super("The store the locks are kept in could not be reached.", { cause });
  }
}

/**
 * One exchange with the store, bounded in time. A connection that is down
 * queues commands without limit (`maxRetriesPerRequest: null`, which BullMQ
 * requires); a request must not wait on that.
 */
async function ask<T>(
  connection: Redis | null,
  run: (redis: WithLockScripts) => Promise<T>,
): Promise<T> {
  if (!connection) throw new LockStoreError(new Error("no connection"));
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      run(prepare(connection)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), COMMAND_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    throw new LockStoreError(error);
  } finally {
    clearTimeout(timer);
  }
}

function assertTtl(ttlMs: number): void {
  if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_LOCK_TTL_MS) {
    throw new Error(
      `A lock's ttlMs is a whole number of milliseconds from 1 to ${MAX_LOCK_TTL_MS}: every ` +
        "lock has a lifetime.",
    );
  }
}

export interface Locks {
  /** Run `work` while holding `key`; `LockBusyError` at once when somebody holds it. */
  withLock<T>(key: string, options: LockOptions, work: () => Promise<T>): Promise<T>;
  /** Take `key`, or null when somebody holds it. For work that outlives the caller. */
  acquire(key: string, options: LockOptions): Promise<LockHandle | null>;
  /** The handle of a lock taken elsewhere, from its token. Asks the store nothing. */
  resume(key: string, token: string): LockHandle;
}

/**
 * The locks kept in one store, as one process sees them. The process's own are
 * `locks`; a test makes a second over a connection of its own, which is what a
 * second process is.
 */
export function createLocks(connection: () => Redis | null): Locks {
  const handle = (key: string, token: string): LockHandle => ({
    token,
    async extend(ttlMs: number): Promise<boolean> {
      assertTtl(ttlMs);
      try {
        return (await ask(connection(), (redis) => redis.limitsExtend(key, token, ttlMs))) === 1;
      } catch (error) {
        logger.warn({ err: error, lock: key }, "a lock could not be extended: store unreachable");
        return false;
      }
    },
    async release(): Promise<void> {
      try {
        await ask(connection(), (redis) => redis.limitsRelease(key, token));
      } catch (error) {
        // The work is done and must not fail for this. The lifetime frees it.
        logger.warn({ err: error, lock: key }, "a lock was not released and will run out instead");
      }
    },
  });

  const acquire = async (name: string, options: LockOptions): Promise<LockHandle | null> => {
    assertLimitKey(name);
    assertTtl(options.ttlMs);
    const key = lockKey(name);
    // 20 bytes from the system's source, as the Redis documentation assumes.
    const token = randomBytes(20).toString("hex");
    let taken: string | null;
    try {
      taken = await ask(connection(), (redis) => redis.set(key, token, "PX", options.ttlMs, "NX"));
    } catch (error) {
      if (!(error instanceof LockStoreError)) throw error;
      // 🔒 Refused, never assumed: a lock that could not be taken is not held.
      logger.warn({ err: error, lock: key }, "a lock could not be taken: store unreachable");
      throw new ServiceUnavailableError({ messageKey: "limits.unavailable" });
    }
    return taken === "OK" ? handle(key, token) : null;
  };

  return Object.freeze({
    acquire,
    async withLock<T>(name: string, options: LockOptions, work: () => Promise<T>): Promise<T> {
      const held = await acquire(name, options);
      if (!held) throw new LockBusyError(name, { messageKey: "limits.busy" });
      try {
        return await work();
      } finally {
        await held.release();
      }
    },
    resume(name: string, token: string): LockHandle {
      assertLimitKey(name);
      if (typeof token !== "string" || token === "") {
        throw new Error(`The lock "${name}" is resumed by the token its holder was given.`);
      }
      return handle(lockKey(name), token);
    },
  });
}

/** This process's locks. */
export const locks: Locks = createLocks(ownRedis);
