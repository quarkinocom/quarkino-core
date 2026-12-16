import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { Redis } from "ioredis";
import { prisma } from "../helpers/db.js";
import {
  currentWorkerSlot,
  isSharded,
  resolveWorkerCount,
  workerDatabaseUrl,
  workerRedisUrl,
} from "../setup/workers.js";

/**
 * Proves the sharding contract of M30 T30.1: when the suite runs across N
 * workers, each one is confined to its own database and its own Redis logical
 * DB. Cross-worker leakage is exactly the class of bug that produced the M29
 * wallet flake (a cached "no EUR" currency config surviving from another test
 * file), so it is asserted rather than assumed.
 *
 * The proof does not depend on how Vitest happens to schedule files: instead of
 * hoping two workers run at the same moment, this worker writes a sentinel into
 * its own resources and then reaches directly into a NEIGHBOUR's database and
 * Redis index to confirm the sentinel is not there.
 */
describe("worker isolation", () => {
  const sharded = isSharded();
  const slot = currentWorkerSlot();
  /** Any slot that isn't ours; with a single worker there is no neighbour to check. */
  const neighbour = slot === 1 ? 2 : 1;
  const sentinel = `t30-1-sentinel-w${slot}`;
  /** The un-sharded `REDIS_URL`, stashed by `per-worker-env` before it rewrote it. */
  const baseRedisUrl = process.env.TEST_REDIS_BASE_URL ?? process.env.REDIS_URL ?? "";

  beforeAll(async () => {
    await prisma.setting.deleteMany({ where: { key: sentinel } });
  });

  afterAll(async () => {
    await prisma.setting.deleteMany({ where: { key: sentinel } });
  });

  it("points this worker at its own database and Redis logical DB", () => {
    if (!sharded) {
      expect(resolveWorkerCount()).toBe(1);
      return;
    }
    expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(new RegExp(`_w${slot}$`));
    expect(process.env.REDIS_URL).toBe(workerRedisUrl(baseRedisUrl, slot));
  });

  /**
   * The suffix check above proves the worker got *a* per-worker database. It
   * does not prove it got **this checkout's**.
   *
   * That distinction is not academic: `vitest.config.ts` derives the test
   * database from `process.env`, and until T30.7 it did so before anything had
   * loaded `.env`. Three worktrees, each with its own `TEST_DATABASE_URL` in its
   * own `.env`, therefore all silently fell back to the hardcoded default and
   * ran against the MAIN checkout's database — passing the suffix assertion the
   * whole time, and truncating each other's tables the moment two ran together.
   */
  it("uses this checkout's configured database, not another checkout's", () => {
    if (!sharded) return;
    const configured = process.env.TEST_DATABASE_URL;
    expect(configured, "vitest.config.ts must export the resolved test database URL").toBeTruthy();
    expect(process.env.DATABASE_URL).toBe(workerDatabaseUrl(configured ?? "", slot));
  });

  it("does not let a row written here appear in a neighbouring worker's database", async () => {
    if (!sharded || neighbour > resolveWorkerCount()) return;

    await prisma.setting.create({
      data: { key: sentinel, group: "harness", label: "worker isolation sentinel", type: "TEXT" },
    });
    expect(await prisma.setting.count({ where: { key: sentinel } })).toBe(1);

    const base = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "";
    const other = new Client({
      connectionString: workerDatabaseUrl(stripWorkerSuffix(base), neighbour),
    });
    await other.connect();
    try {
      const { rows } = await other.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM "settings" WHERE key = $1',
        [sentinel],
      );
      expect(rows[0]?.count).toBe("0");
    } finally {
      await other.end();
    }
  });

  it("does not let a Redis key written here appear in a neighbouring worker's keyspace", async () => {
    if (!sharded || neighbour > resolveWorkerCount()) return;

    const mine = new Redis(process.env.REDIS_URL ?? "");
    // Derive the neighbour from the BASE url, not from ours — ours has already
    // been rewritten, and re-deriving from it would land back on our own index.
    const theirs = new Redis(workerRedisUrl(baseRedisUrl, neighbour));
    try {
      await mine.set(sentinel, "1", "EX", 30);
      expect(await mine.get(sentinel)).toBe("1");
      expect(await theirs.get(sentinel)).toBeNull();
    } finally {
      await mine.del(sentinel).catch(() => undefined);
      mine.disconnect();
      theirs.disconnect();
    }
  });
});

/**
 * `TEST_DATABASE_URL` is the un-sharded base, but `DATABASE_URL` has already
 * been rewritten to this worker's clone — so fall back safely by removing a
 * `_w<n>` suffix before deriving a neighbour's name.
 */
function stripWorkerSuffix(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = parsed.pathname.replace(/_w\d+$/, "");
  return parsed.toString();
}
