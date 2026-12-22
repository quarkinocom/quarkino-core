import { locks } from "../limits/lock.js";
import { runAllPurgeJobs, type PurgeRunResult } from "./registry.js";

/**
 * The lock the scheduled sweep and an operator's "purge now" both take, so the
 * two never delete at once. An efficiency lock, not a correctness one: every
 * purge is idempotent, and what the lock saves is two sweeps scanning the same
 * tables. Its lifetime outlasts any sweep this system has run.
 */
export const RETENTION_PURGE_LOCK = "retention:purge";
const RETENTION_PURGE_LOCK_TTL_MS = 30 * 60 * 1000;

/**
 * Run every registered purge, unless another sweep is running.
 *
 * `null` means somebody holds the lock and nothing was run: the caller decides
 * whether that is a skip (the schedule) or a refusal (an operator).
 */
export async function sweepRetention(): Promise<PurgeRunResult[] | null> {
  const held = await locks.acquire(RETENTION_PURGE_LOCK, { ttlMs: RETENTION_PURGE_LOCK_TTL_MS });
  if (!held) return null;
  try {
    return await runAllPurgeJobs();
  } finally {
    await held.release();
  }
}
