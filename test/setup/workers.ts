import { cpus } from "node:os";

/**
 * Shared worker-topology helpers (M30 T30.1).
 *
 * The suite can run either the way it always has — one process, one test
 * database, files serialized — or spread across N worker processes, each with
 * its **own** database and its own Redis logical DB. Three places need to agree
 * on that topology and they run in three different processes:
 *
 *   - `vitest.config.ts`      decides how many forks to spawn (main process),
 *   - `test/setup/global-setup.ts` provisions one database per worker (main process),
 *   - `test/setup/per-worker-env.ts` points each worker at its own resources (worker process).
 *
 * so the arithmetic lives here once rather than being re-derived (and drifting)
 * in each of them.
 *
 * Vitest exposes two worker identifiers and only one of them is usable here:
 * `VITEST_WORKER_ID` increments for every worker ever spawned (with the default
 * `isolate: true`, that is once per test FILE), while `VITEST_POOL_ID` is the
 * slot index and stays within `1..maxForks`. Databases are provisioned per slot,
 * so `VITEST_POOL_ID` is the one to key on.
 */

/** Redis ships with 16 logical databases (0–15); slot 0 is left to the app's own default. */
const MAX_REDIS_LOGICAL_DBS = 15;

/**
 * How many worker processes the suite should use.
 *
 * `TEST_WORKERS=1` is the escape hatch: it restores the historical single
 * database, files-in-sequence behaviour exactly, which is what you want when a
 * failure needs to be reproduced deterministically.
 */
export function resolveWorkerCount(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env.TEST_WORKERS);
  if (Number.isInteger(configured) && configured > 0) {
    return Math.min(configured, MAX_REDIS_LOGICAL_DBS);
  }
  // Leave room for Postgres, Redis and the editor: half the cores, capped so a
  // big machine doesn't open more connections than Postgres will accept.
  const half = Math.floor(cpus().length / 2);
  return Math.min(Math.max(half, 1), 6);
}

/** True when the suite is sharded — i.e. per-worker resources are in play. */
export function isSharded(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveWorkerCount(env) > 1;
}

/**
 * The slot this worker occupies, `1..resolveWorkerCount()`.
 *
 * 🔴 **The fallback to 1 is only legal when the suite is not sharded (#761).**
 *
 * It used to be unconditional, and that is a silent default in the one place a
 * silent default cannot be afforded. `VITEST_POOL_ID` missing under sharding
 * would put EVERY worker on slot 1 — one database, one Redis index, several
 * processes truncating each other mid-file — and nothing would have said so:
 *
 * - `worker-isolation.test.ts` asserts this worker's URL ends in `_w<slot>` and
 *   that a NEIGHBOURING slot cannot see its sentinel. With every worker on slot
 *   1 both hold: the suffix is `_w1`, and slot 2's database is genuinely empty.
 *   Every assertion in that file is about slot 1 versus slot 2; none is about
 *   how many processes are inside slot 1.
 * - `global-setup` provisions the slots it expects, so the databases exist.
 *
 * The result would be a green suite that occasionally fails somewhere else with
 * a foreign-key violation, because one process truncated a table another was
 * mid-way through seeding. That is the shape of the two unexplained gate runs
 * in #761 — not proof that this is what happened, but a hole big enough that it
 * has to be closed before anything else is suspected.
 *
 * So under sharding this REFUSES. A loud failure at worker start beats a green
 * run whose numbers describe several processes sharing one database.
 */
export function currentWorkerSlot(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.VITEST_POOL_ID;
  const slot = Number(raw);
  const valid = Number.isInteger(slot) && slot > 0;
  if (valid) return slot;
  if (!isSharded(env)) return 1;
  throw new Error(
    `VITEST_POOL_ID is ${raw === undefined ? "not set" : `"${raw}"`}, but the suite is sharded ` +
      `across ${resolveWorkerCount(env)} workers. Defaulting to slot 1 would put every worker on ` +
      `one database and one Redis index, which reads as isolation and is not — see #761.`,
  );
}

/** Every slot the suite will use, in order. */
export function workerSlots(env: NodeJS.ProcessEnv = process.env): number[] {
  return Array.from({ length: resolveWorkerCount(env) }, (_, i) => i + 1);
}

/** `postgresql://…/ilp_test` → `postgresql://…/ilp_test_w3`. */
export function workerDatabaseUrl(baseUrl: string, slot: number): string {
  const url = new URL(baseUrl);
  url.pathname = `/${databaseNameFor(url.pathname.slice(1), slot)}`;
  return url.toString();
}

/** `ilp_test` → `ilp_test_w3`. Kept separate so the provisioner can name databases without URLs. */
export function databaseNameFor(baseName: string, slot: number): string {
  return `${baseName}_w${slot}`;
}

/**
 * The template database the per-worker copies are cloned from. Migrated once,
 * then `CREATE DATABASE … TEMPLATE` gives every worker an identical schema
 * without paying for N migration runs.
 */
export function templateDatabaseName(baseName: string): string {
  return `${baseName}_tpl`;
}

/**
 * `redis://host:6379` → `redis://host:6379/3`, so a `FLUSHDB` or a cached key in
 * one worker cannot be observed by another.
 *
 * With no logical DB in the base URL (or an explicit `/0`), slot `k` lands on
 * index `k` — the original behaviour, which leaves index 0 to the app's default.
 *
 * A **non-zero** logical DB in the base URL is treated as the start of a block
 * rather than being replaced: slot `k` lands on `base + k - 1`. Without that,
 * every checkout's slot 3 lands on Redis DB 3, and two suites running at once
 * flush each other's cache and rate-limit keys — failures that look like flakes
 * and are not. T30.7's worktrees avoid the problem outright by each getting
 * their own Redis container (16 logical databases do not stretch to a main
 * checkout plus three worktrees), so this offset is the fallback for anyone
 * pointing two checkouts at one instance.
 *
 * Throws when the block would run past Redis's 16 logical databases instead of
 * wrapping onto a neighbour's keyspace: a loud misconfiguration beats a silent
 * collision, which is the whole point of the change.
 */
export function workerRedisUrl(baseUrl: string, slot: number): string {
  const url = new URL(baseUrl);
  const declared = Number(url.pathname.slice(1));
  const base = Number.isInteger(declared) && declared > 0 ? declared : 0;
  const index = base > 0 ? base + slot - 1 : slot;
  if (index > MAX_REDIS_LOGICAL_DBS) {
    throw new Error(
      `Redis logical DB ${index} is out of range (0–${MAX_REDIS_LOGICAL_DBS}): ` +
        `the base URL starts this worktree's block at ${base} and TEST_WORKERS asks for slot ${slot}. ` +
        `Lower TEST_WORKERS, or move the worktree's REDIS_URL block down.`,
    );
  }
  url.pathname = `/${index}`;
  return url.toString();
}

/** Postgres identifiers can't be parameterized, so anything interpolated is checked first. */
export function assertSafeDatabaseName(name: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(name)) {
    throw new Error(`Refusing to use an unsafe database name: ${name}`);
  }
  return name;
}
