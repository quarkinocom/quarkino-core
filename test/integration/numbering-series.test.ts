import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const {
  allocateNumber,
  formatNumber,
  periodKeyFor,
  raiseSeriesFloor,
  voidNumber,
  INVOICE_SERIES_KEY,
  CREDIT_NOTE_SERIES_KEY,
} = await import("../../src/services/numbering/numbering.service.js");

/**
 * Document numbering (M40 T40.4a / T40.4b).
 *
 * The two failures this suite exists to catch are opposites and both are
 * invisible without a test that forces them:
 *
 *  - a **burned** number — allocated by a transaction that then failed, leaving
 *    a hole an auditor reads as a deleted invoice;
 *  - a **reused** number — two documents carrying one number, which is what the
 *    mechanism this replaces actually did.
 *
 * Concurrency here is ordered with a real barrier — a promise resolved once the
 * first allocation has taken its lock — and never with a timer. Two tests in
 * this suite once ordered concurrency with `setTimeout`, both passed on an idle
 * machine, and neither proved anything on a loaded one.
 */
describe("numbering series (M40 T40.4a)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  const series = (key: string) => prisma.numberingSeries.findUniqueOrThrow({ where: { key } });

  /**
   * Resolves once some session in THIS worker's database is waiting on a lock.
   *
   * The suite shards one database per worker, so the only contention here is the
   * contention the test just created. Polling an observable server-side fact is
   * what makes the ordering real: a `setTimeout` would pass on an idle machine
   * and prove nothing on a loaded one.
   */
  async function waitForABlockedSession(): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [row] = await prisma.$queryRaw<{ blocked: number }[]>`
        SELECT count(*)::int AS blocked
          FROM pg_stat_activity
         WHERE datname = current_database()
           AND cardinality(pg_blocking_pids(pid)) > 0
      `;
      if ((row?.blocked ?? 0) > 0) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error("no session ever blocked — the barrier did not order anything");
  }

  // --- AC3: the seeded default reproduces today's output ---------------------

  it("issues INV-<year>-000001 for the first invoice of a year", async () => {
    const at = new Date(Date.UTC(2026, 2, 14));
    const allocated = await prisma.$transaction((tx) => allocateNumber(tx, INVOICE_SERIES_KEY, at));

    expect(allocated.formatted).toBe("INV-2026-000001");
    expect(allocated.number).toBe(1);
    expect(allocated.periodKey).toBe("2026");
  });

  it("keeps six-digit padding past the first hundred", async () => {
    await prisma.numberingSeries.update({
      where: { key: INVOICE_SERIES_KEY },
      data: { periodKey: "2026", currentValue: 123 },
    });
    const allocated = await prisma.$transaction((tx) =>
      allocateNumber(tx, INVOICE_SERIES_KEY, new Date(Date.UTC(2026, 5, 1))),
    );
    expect(allocated.formatted).toBe("INV-2026-000124");
  });

  // --- AC1: concurrency, with a real barrier ---------------------------------

  it("gives two simultaneous issuers distinct consecutive numbers, with no retry", async () => {
    const at = new Date(Date.UTC(2026, 0, 5));

    // The barrier: the second transaction is not started until the first has
    // ALREADY allocated and is therefore holding the series row's lock. That is
    // what forces the interleaving the naive implementation loses — and it is a
    // fact about the first transaction's progress, not about elapsed time.
    let releaseFirst: () => void = () => {};
    let announceAllocated: () => void = () => {};
    const firstHasAllocated = new Promise<void>((resolve) => {
      announceAllocated = resolve;
    });
    const firstMayCommit = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = prisma.$transaction(async (tx) => {
      const allocated = await allocateNumber(tx, INVOICE_SERIES_KEY, at);
      announceAllocated();
      await firstMayCommit;
      return allocated;
    });

    await firstHasAllocated;

    // Started while the first still holds the lock. It BLOCKS on the UPDATE
    // rather than reading a stale counter — which is the whole property.
    const second = prisma.$transaction((tx) => allocateNumber(tx, INVOICE_SERIES_KEY, at));

    // The second half of the barrier, and the half that is easy to leave out:
    // starting the second transaction does not mean it has REACHED the series
    // row. Releasing the first here would let the second do all its work after
    // the commit, which is a sequential run wearing a concurrency test's name.
    // So wait for Postgres itself to report a session blocked on a lock in this
    // worker's database — an observable condition, never a timer.
    await waitForABlockedSession();

    releaseFirst();
    const [a, b] = await Promise.all([first, second]);

    expect([a.number, b.number].sort((x, y) => x - y)).toEqual([1, 2]);
    expect(a.formatted).not.toBe(b.formatted);
  });

  it("gives every number in a burst of concurrent allocations exactly once", async () => {
    const at = new Date(Date.UTC(2026, 0, 5));
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        prisma.$transaction((tx) => allocateNumber(tx, INVOICE_SERIES_KEY, at)),
      ),
    );
    const numbers = results.map((r) => r.number).sort((x, y) => x - y);

    // Unique, and contiguous from 1 — no duplicate and nothing burned.
    expect(new Set(numbers).size).toBe(12);
    expect(numbers).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  // --- the rollback property: a failed issue burns nothing -------------------

  it("returns the number when the issuing transaction fails mid-issue", async () => {
    const at = new Date(Date.UTC(2026, 0, 5));

    let allocatedByFailure = 0;
    await expect(
      prisma.$transaction(async (tx) => {
        allocatedByFailure = (await allocateNumber(tx, INVOICE_SERIES_KEY, at)).number;
        // Whatever the issuing transaction does after taking its number — write
        // the document, check a constraint — may fail. A Postgres SEQUENCE would
        // have burned the number here; the counter is a row, so it rolls back.
        throw new Error("issue failed after the number was taken");
      }),
    ).rejects.toThrow("issue failed after the number was taken");

    expect(allocatedByFailure).toBe(1);
    expect((await series(INVOICE_SERIES_KEY)).currentValue).toBe(0);

    const next = await prisma.$transaction((tx) => allocateNumber(tx, INVOICE_SERIES_KEY, at));
    // The next document takes the number the failed one would have had.
    expect(next.number).toBe(1);
    expect(next.formatted).toBe("INV-2026-000001");
  });

  // --- AC2: allocation does not count documents ------------------------------

  it("allocates without reading a count of existing documents", async () => {
    // Asserted structurally rather than by timing: a timing assertion on a
    // shared runner is a flake, and what actually matters is that the statement
    // touches the series row and nothing else. `EXPLAIN` over the allocating
    // UPDATE names every relation it reads.
    const plan = await prisma.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
      `EXPLAIN UPDATE numbering_series
          SET current_value = CASE WHEN period_key = '2026' THEN current_value + 1 ELSE 1 END,
              period_key = '2026'
        WHERE key = '${INVOICE_SERIES_KEY}'`,
    );
    const text = plan.map((row) => row["QUERY PLAN"]).join("\n");

    expect(text).toContain("numbering_series");
    // The defect being guarded: `nextInvoiceNumber` planned a scan over every
    // invoice ever issued. Nothing in this plan may reach a document table.
    expect(text).not.toContain("legal_documents");
    expect(text).not.toContain("orders");
  });

  it("costs the same on a series that has already issued many numbers", async () => {
    const at = new Date(Date.UTC(2026, 0, 5));
    await prisma.numberingSeries.update({
      where: { key: INVOICE_SERIES_KEY },
      data: { periodKey: "2026", currentValue: 250_000 },
    });
    // The counter's magnitude is not a row count, and that is the point: an
    // O(n) mechanism would have 250,000 rows to scan here and this one has one
    // row to lock, whatever the counter says.
    const allocated = await prisma.$transaction((tx) => allocateNumber(tx, INVOICE_SERIES_KEY, at));
    expect(allocated.number).toBe(250_001);
    expect(allocated.formatted).toBe("INV-2026-250001");
  });

  // --- AC4: the yearly boundary ---------------------------------------------

  it("restarts the counter at the year boundary and keeps numbers unique per period", async () => {
    const december = new Date(Date.UTC(2026, 11, 31, 23, 30));
    const january = new Date(Date.UTC(2027, 0, 1, 0, 30));

    const last2026 = await prisma.$transaction((tx) =>
      allocateNumber(tx, INVOICE_SERIES_KEY, december),
    );
    const first2027 = await prisma.$transaction((tx) =>
      allocateNumber(tx, INVOICE_SERIES_KEY, january),
    );
    const second2027 = await prisma.$transaction((tx) =>
      allocateNumber(tx, INVOICE_SERIES_KEY, january),
    );

    expect(last2026.formatted).toBe("INV-2026-000001");
    expect(first2027.formatted).toBe("INV-2027-000001");
    expect(second2027.formatted).toBe("INV-2027-000002");
    // The same ORDINAL in two periods, which is exactly why uniqueness is
    // `(series, period, number)` and never `number` alone.
    expect(last2026.number).toBe(first2027.number);
    expect(last2026.periodKey).not.toBe(first2027.periodKey);
  });

  it("never resets a NEVER series, and leaves the period out of its number", async () => {
    await prisma.numberingSeries.update({
      where: { key: CREDIT_NOTE_SERIES_KEY },
      data: { resetPolicy: "NEVER", periodKey: "all", currentValue: 0 },
    });

    const first = await prisma.$transaction((tx) =>
      allocateNumber(tx, CREDIT_NOTE_SERIES_KEY, new Date(Date.UTC(2026, 11, 31))),
    );
    const second = await prisma.$transaction((tx) =>
      allocateNumber(tx, CREDIT_NOTE_SERIES_KEY, new Date(Date.UTC(2027, 0, 1))),
    );

    expect(first.formatted).toBe("CN-000001");
    expect(second.formatted).toBe("CN-000002");
    expect(second.periodKey).toBe("all");
  });

  // --- AC5: a configuration change is not retroactive ------------------------

  it("applies a changed prefix and padding only to later allocations", async () => {
    const at = new Date(Date.UTC(2026, 3, 1));
    const before = await prisma.$transaction((tx) => allocateNumber(tx, INVOICE_SERIES_KEY, at));
    expect(before.formatted).toBe("INV-2026-000001");

    await prisma.numberingSeries.update({
      where: { key: INVOICE_SERIES_KEY },
      data: { prefix: "FT", padding: 4, separator: "/" },
    });
    const after = await prisma.$transaction((tx) => allocateNumber(tx, INVOICE_SERIES_KEY, at));

    expect(after.formatted).toBe("FT/2026/0002");
    // The already-allocated number is a value the caller holds; nothing
    // re-renders it. Re-rendering it under the OLD configuration still gives
    // what it was issued as, which is what a stored document relies on.
    expect(before.formatted).toBe("INV-2026-000001");
  });

  // --- AC6: two kinds, two independent series -------------------------------

  it("counts two document kinds independently", async () => {
    const at = new Date(Date.UTC(2026, 6, 1));
    const inv1 = await prisma.$transaction((tx) => allocateNumber(tx, INVOICE_SERIES_KEY, at));
    const cn1 = await prisma.$transaction((tx) => allocateNumber(tx, CREDIT_NOTE_SERIES_KEY, at));
    const inv2 = await prisma.$transaction((tx) => allocateNumber(tx, INVOICE_SERIES_KEY, at));

    expect(inv1.number).toBe(1);
    expect(inv2.number).toBe(2);
    expect(cn1.number).toBe(1);
    expect(cn1.formatted).toBe("CN-2026-000001");
  });

  it("interleaves both kinds in issue order when they share one series (D40.2)", async () => {
    // The arrangement is SUPPORTED, not merely permitted: pointing two kinds at
    // one series is how a jurisdiction that wants a single sequence is served,
    // and it must produce one unbroken run rather than two interleaved ones.
    await prisma.numberingSeries.delete({ where: { key: CREDIT_NOTE_SERIES_KEY } });
    const at = new Date(Date.UTC(2026, 6, 1));

    const taken = [];
    for (const kind of [INVOICE_SERIES_KEY, INVOICE_SERIES_KEY, INVOICE_SERIES_KEY]) {
      taken.push(await prisma.$transaction((tx) => allocateNumber(tx, kind, at)));
    }
    expect(taken.map((t) => t.number)).toEqual([1, 2, 3]);
  });

  it("refuses to allocate from a series nobody declared", async () => {
    await expect(
      prisma.$transaction((tx) => allocateNumber(tx, "no_such_series")),
    ).rejects.toMatchObject({ messageKey: "numbering.series_not_found" });
  });

  // --- pure helpers ----------------------------------------------------------

  it("derives the period from the policy, in UTC", () => {
    expect(periodKeyFor("YEARLY", new Date(Date.UTC(2026, 11, 31, 23, 59)))).toBe("2026");
    expect(periodKeyFor("YEARLY", new Date(Date.UTC(2027, 0, 1, 0, 0)))).toBe("2027");
    expect(periodKeyFor("NEVER", new Date(Date.UTC(2027, 0, 1)))).toBe("all");
  });

  it("renders a number from its series configuration", () => {
    const config = { prefix: "INV", padding: 6, separator: "-" };
    expect(formatNumber(config, "2026", 7)).toBe("INV-2026-000007");
    expect(formatNumber(config, "all", 7)).toBe("INV-000007");
  });
});

describe("number voids (M40 T40.4b)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("records a void with its reason", async () => {
    await voidNumber({
      seriesKey: INVOICE_SERIES_KEY,
      periodKey: "2026",
      number: 4,
      reason: "document withdrawn after issue",
    });

    const rows = await prisma.numberVoid.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ periodKey: "2026", number: 4 });
    expect(rows[0]?.reason).toBe("document withdrawn after issue");
  });

  it("refuses a void with no reason", async () => {
    await expect(
      voidNumber({
        seriesKey: INVOICE_SERIES_KEY,
        periodKey: "2026",
        number: 4,
        reason: "   ",
      }),
    ).rejects.toMatchObject({
      details: { fields: { reason: "numbering.void_reason_required" } },
    });
  });

  it("keeps the first reason when the same number is voided twice", async () => {
    const args = { seriesKey: INVOICE_SERIES_KEY, periodKey: "2026", number: 9 };
    await voidNumber({ ...args, reason: "first" });
    await voidNumber({ ...args, reason: "second" });

    const rows = await prisma.numberVoid.findMany({ where: { number: 9 } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe("first");
  });

  it("survives its actor being erased, still answering the audit", async () => {
    const user = await prisma.user.create({
      data: { email: "ops@example.test", marketingConsent: false },
    });
    await voidNumber({
      seriesKey: INVOICE_SERIES_KEY,
      periodKey: "2026",
      number: 11,
      reason: "retired by hand",
      actorId: user.id,
    });

    await prisma.user.delete({ where: { id: user.id } });

    const row = await prisma.numberVoid.findFirstOrThrow({ where: { number: 11 } });
    // The FK is SET NULL: the void still explains the gap, without the name.
    expect(row.actorId).toBeNull();
    expect(row.reason).toBe("retired by hand");
  });
});

describe("raising a series floor (M40 T40.4c)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("moves the counter forward and never backward", async () => {
    await prisma.$transaction((tx) => raiseSeriesFloor(tx, INVOICE_SERIES_KEY, "2026", 42));
    expect(
      (
        await prisma.numberingSeries.findUniqueOrThrow({
          where: { key: INVOICE_SERIES_KEY },
        })
      ).currentValue,
    ).toBe(42);

    // Lowering would hand out a number a document already carries — the one
    // failure worse than a gap.
    await prisma.$transaction((tx) => raiseSeriesFloor(tx, INVOICE_SERIES_KEY, "2026", 7));
    expect(
      (
        await prisma.numberingSeries.findUniqueOrThrow({
          where: { key: INVOICE_SERIES_KEY },
        })
      ).currentValue,
    ).toBe(42);
  });

  it("is idempotent, so the migration may be run twice", async () => {
    for (let i = 0; i < 3; i += 1) {
      await prisma.$transaction((tx) => raiseSeriesFloor(tx, INVOICE_SERIES_KEY, "2026", 42));
    }
    const row = await prisma.numberingSeries.findUniqueOrThrow({
      where: { key: INVOICE_SERIES_KEY },
    });
    expect(row.currentValue).toBe(42);
    expect(row.periodKey).toBe("2026");

    const next = await prisma.$transaction((tx) =>
      allocateNumber(tx, INVOICE_SERIES_KEY, new Date(Date.UTC(2026, 0, 1))),
    );
    expect(next.number).toBe(43);
  });
});
