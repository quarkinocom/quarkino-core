import { describe, expect, it } from "vitest";
import {
  assertSafeDatabaseName,
  currentWorkerSlot,
  databaseNameFor,
  isSharded,
  resolveWorkerCount,
  templateDatabaseName,
  workerDatabaseUrl,
  workerRedisUrl,
  workerSlots,
} from "../setup/workers.js";

/**
 * The pure half of the sharded test harness (M30 T30.1). These helpers decide
 * which database and which Redis index every worker gets, and three separate
 * processes rely on them agreeing — so they are unit-tested directly rather
 * than only observed through a suite run.
 */
describe("resolveWorkerCount", () => {
  it("honours an explicit TEST_WORKERS", () => {
    expect(resolveWorkerCount({ TEST_WORKERS: "4" })).toBe(4);
  });

  it("treats TEST_WORKERS=1 as the single-database escape hatch", () => {
    expect(resolveWorkerCount({ TEST_WORKERS: "1" })).toBe(1);
    expect(isSharded({ TEST_WORKERS: "1" })).toBe(false);
    expect(isSharded({ TEST_WORKERS: "2" })).toBe(true);
  });

  it("caps at the number of Redis logical databases", () => {
    expect(resolveWorkerCount({ TEST_WORKERS: "99" })).toBe(15);
  });

  it("falls back to a sane default for junk values", () => {
    for (const value of ["0", "-3", "abc", "2.5", ""]) {
      const count = resolveWorkerCount({ TEST_WORKERS: value });
      expect(count).toBeGreaterThanOrEqual(1);
      expect(count).toBeLessThanOrEqual(6);
    }
  });
});

describe("worker slots", () => {
  it("enumerates every slot in order", () => {
    expect(workerSlots({ TEST_WORKERS: "3" })).toEqual([1, 2, 3]);
  });

  it("reads this worker's slot from VITEST_POOL_ID", () => {
    // VITEST_WORKER_ID keeps incrementing per spawned worker; POOL_ID is the
    // bounded slot index, which is what databases are provisioned against.
    expect(currentWorkerSlot({ VITEST_POOL_ID: "3", VITEST_WORKER_ID: "97" })).toBe(3);
  });

  it("defaults to slot 1 when Vitest hasn't set an id AND the suite is not sharded", () => {
    // Single-worker mode has one database and one Redis index by definition, so
    // there is nothing for a slot number to disambiguate.
    expect(currentWorkerSlot({ TEST_WORKERS: "1" })).toBe(1);
  });

  it("🔴 REFUSES to default when the suite IS sharded (#761)", () => {
    // The case this replaces returned 1 unconditionally. Under sharding that
    // puts every worker on `_w1` and Redis index 1 — which passes every
    // assertion in `worker-isolation.test.ts`, because they all compare this
    // slot against a NEIGHBOURING slot and none counts the processes inside
    // one. A silent default here is a shared database that reads as isolation.
    expect(() => currentWorkerSlot({ TEST_WORKERS: "4" })).toThrow(/VITEST_POOL_ID/);
    expect(() => currentWorkerSlot({ TEST_WORKERS: "4", VITEST_POOL_ID: "" })).toThrow(
      /not set|""/,
    );
    expect(() => currentWorkerSlot({ TEST_WORKERS: "4", VITEST_POOL_ID: "0" })).toThrow();
    expect(() => currentWorkerSlot({ TEST_WORKERS: "4", VITEST_POOL_ID: "abc" })).toThrow();
  });

  it("takes the id when it is set, sharded or not", () => {
    expect(currentWorkerSlot({ TEST_WORKERS: "4", VITEST_POOL_ID: "3" })).toBe(3);
    expect(currentWorkerSlot({ TEST_WORKERS: "1", VITEST_POOL_ID: "2" })).toBe(2);
  });
});

describe("database naming", () => {
  const base = "postgresql://postgres:postgres@localhost:5435/ilp_test";

  it("suffixes the database name per slot", () => {
    expect(workerDatabaseUrl(base, 2)).toBe(
      "postgresql://postgres:postgres@localhost:5435/ilp_test_w2",
    );
    expect(databaseNameFor("ilp_test", 7)).toBe("ilp_test_w7");
  });

  it("keeps credentials, host and port untouched", () => {
    const url = new URL(workerDatabaseUrl(base, 5));
    expect(url.host).toBe("localhost:5435");
    expect(url.username).toBe("postgres");
  });

  it("names the template every clone comes from", () => {
    expect(templateDatabaseName("ilp_test")).toBe("ilp_test_tpl");
  });

  it("rejects identifiers that cannot be safely interpolated", () => {
    expect(() => assertSafeDatabaseName('shop"; DROP DATABASE postgres; --')).toThrow(/unsafe/);
    expect(assertSafeDatabaseName("ilp_test_w1")).toBe("ilp_test_w1");
  });
});

describe("redis naming", () => {
  it("assigns one logical database per slot", () => {
    expect(workerRedisUrl("redis://localhost:6385", 3)).toBe("redis://localhost:6385/3");
  });

  it("treats a zero logical database in the URL as no offset", () => {
    expect(workerRedisUrl("redis://localhost:6385/0", 4)).toBe("redis://localhost:6385/4");
  });

  // Regression: an earlier version of the block-offset change computed
  // `base + slot - 1` unconditionally, which shifted every existing checkout
  // down by one and put worker 1 on index 0 — the index deliberately left to
  // the app's own default.
  it("does not shift the un-offset mapping: slot k lands on index k", () => {
    expect(workerRedisUrl("redis://localhost:6385", 1)).toBe("redis://localhost:6385/1");
    expect(workerRedisUrl("redis://localhost:6385/0", 1)).toBe("redis://localhost:6385/1");
  });

  // T30.7: worktree N declares its own block start so two concurrent sessions
  // cannot both put their slot 3 on Redis DB 3 and flush each other's keys.
  it("treats a non-zero logical database in the URL as the block start", () => {
    expect(workerRedisUrl("redis://localhost:6385/6", 1)).toBe("redis://localhost:6385/6");
    expect(workerRedisUrl("redis://localhost:6385/6", 5)).toBe("redis://localhost:6385/10");
  });

  it("refuses a block that would run past Redis's 16 logical databases", () => {
    expect(() => workerRedisUrl("redis://localhost:6385/11", 6)).toThrow(/out of range/);
  });
});
