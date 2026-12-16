import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const notifyMock = vi.hoisted(() => ({
  // Typed with the real signature: an untyped `vi.fn()` gives the mock a
  // zero-argument shape, and every `call[0]` below then reads as out of range.
  notify: vi.fn<
    (
      event: string,
      payload: Record<string, string>,
      options?: { dedupeKey?: string },
    ) => Promise<void>
  >(async () => undefined),
}));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { findStockDrift, reconcileStock } =
  await import("../../src/services/inventory/reconcile.js");
const { ledgerBalanceOf, listMovementsForUnit } =
  await import("../../src/services/inventory/ledger.js");
const { runCommerceOpsAlerts } = await import("../../src/services/commerce/ops-alerts.service.js");
const { STOCK_DRIFT_ALERT_KEY } =
  await import("../../src/services/settings/notification-settings.js");

/**
 * Reconciliation (M38 T38.3c).
 *
 * AC2 is the important one and the reason this file exists: a reconciler that
 * silently corrects what it finds destroys the evidence of the bug that caused
 * the drift. Every test below is really about that one property.
 */
describe("stock reconciliation (M38 T38.3c)", () => {
  let productTypeId: string;

  async function unitFor(slug: string, reference = slug.toUpperCase()) {
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: slug,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000, reference },
      },
    });
    return ensureImplicitUnit(entry.id);
  }

  /**
   * Puts the cached figure out of step with the ledger, the way a bug would.
   * Raw SQL on purpose: every path in the codebase is prevented from doing this,
   * which is exactly why the test has to go around them to produce the state.
   */
  async function injectDrift(unitId: string, to: number): Promise<void> {
    await prisma.$executeRawUnsafe(
      `UPDATE "product_units" SET "quantity" = $1 WHERE "id" = $2`,
      to,
      unitId,
    );
  }

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    productTypeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      })
    ).id;
  });

  it("reports zero drift on a healthy database (AC1)", async () => {
    await unitFor("a");
    await unitFor("b");
    const result = await reconcileStock();
    expect(result.checked).toBe(2);
    expect(result.drifted).toEqual([]);
    expect(result.corrected).toBe(0);
  });

  it("finds injected drift and does NOT correct it (AC2, AC3)", async () => {
    const unit = await unitFor("bag", "BAG-1");
    await injectDrift(unit.id, 7); // the ledger still says 1

    const result = await reconcileStock();
    expect(result.drifted).toHaveLength(1);
    expect(result.drifted[0]).toMatchObject({
      productUnitId: unit.id,
      code: "BAG-1",
      cached: 7,
      ledger: 1,
      drift: 6,
    });
    // Read-only by DEFAULT — the caller asked no question about correcting.
    expect(result.corrected).toBe(0);
    expect((await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } })).quantity).toBe(
      7,
    );
    expect(await ledgerBalanceOf(unit.id)).toBe(1);
  });

  it("corrects only when explicitly asked, with a compensating movement (AC3, AC4)", async () => {
    const unit = await unitFor("bag", "BAG-1");
    await injectDrift(unit.id, 7);
    const operator = await prisma.user.create({
      data: { email: "ops@example.test", role: "ADMIN" },
    });

    const result = await reconcileStock({ correct: true, actorId: operator.id });
    expect(result.corrected).toBe(1);

    // The figure was not overwritten — a movement was added that accounts for
    // the difference, and the figure re-derived from the movements.
    const movements = await listMovementsForUnit(unit.id);
    expect(movements).toHaveLength(2); // opening balance + the correction
    expect(movements[0]).toMatchObject({ quantity: 6, kind: "adjustment" });
    expect(movements[0]!.reason.key).toBe("reconciliation");

    const row = await prisma.stockMovement.findFirstOrThrow({
      where: { productUnitId: unit.id, kind: "adjustment" },
    });
    expect(row.actorId).toBe(operator.id); // attributed to whoever asked (AC4)
    expect(row.note).toContain("does not explain it");

    // And afterwards the two agree.
    expect(await ledgerBalanceOf(unit.id)).toBe(7);
    expect((await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } })).quantity).toBe(
      7,
    );
    expect(await findStockDrift()).toEqual([]);
  });

  it("leaves the ledger append-only while correcting", async () => {
    const unit = await unitFor("bag");
    await injectDrift(unit.id, 3);
    const before = await listMovementsForUnit(unit.id);
    await reconcileStock({ correct: true });
    const after = await listMovementsForUnit(unit.id);
    // Nothing was rewritten: every movement that existed still exists, unchanged.
    expect(after.length).toBe(before.length + 1);
    for (const old of before) {
      expect(after.find((m) => m.id === old.id)).toMatchObject({ quantity: old.quantity });
    }
  });

  it("pages through a catalogue rather than loading it whole", async () => {
    for (let i = 0; i < 5; i += 1) await unitFor(`p-${i}`, `P-${i}`);
    const units = await prisma.productUnit.findMany({ select: { id: true } });
    for (const u of units) await injectDrift(u.id, 9);

    // A page size below the row count exercises the cursor.
    const drifted = await findStockDrift(2);
    expect(drifted).toHaveLength(5);
    expect(new Set(drifted.map((d) => d.productUnitId)).size).toBe(5);
  });

  describe("the scheduled sweep (AC5)", () => {
    /** The drift notifications this sweep asked for, typed rather than cast. */
    function driftCalls(): { payload: Record<string, string>; options: { dedupeKey: string } }[] {
      return notifyMock.notify.mock.calls
        .filter((call) => call[0] === "commerce.stock.drift")
        .map((call) => ({
          payload: call[1],
          options: (call[2] ?? {}) as { dedupeKey: string },
        }));
    }

    async function enableAlert() {
      await prisma.setting.create({
        data: {
          key: STOCK_DRIFT_ALERT_KEY,
          group: "commerce",
          label: "Stock drift alert",
          type: "BOOLEAN",
          value: true,
        },
      });
    }

    it("is silent until an operator switches it on", async () => {
      const unit = await unitFor("bag");
      await injectDrift(unit.id, 4);
      const result = await runCommerceOpsAlerts();
      expect(result.stockDrift).toBe(0);
      expect(notifyMock.notify).not.toHaveBeenCalled();
    });

    it("fires once per unit per window, not once per sweep", async () => {
      await enableAlert();
      const unit = await unitFor("bag", "BAG-1");
      await injectDrift(unit.id, 4);

      const now = new Date("2026-08-30T09:00:00.000Z");
      await runCommerceOpsAlerts(now);
      await runCommerceOpsAlerts(new Date("2026-08-30T15:00:00.000Z"));

      // Two sweeps in one day, and the dedupe key is what makes it one message.
      const calls = driftCalls();
      expect(calls).toHaveLength(2); // notify() is called twice...
      const keys = new Set(calls.map((c) => c.options.dedupeKey));
      expect(keys.size).toBe(1); // ...under ONE dedupe key, so one message is sent
      expect([...keys].join()).toContain(unit.id);
    });

    it("reports the drift and corrects nothing", async () => {
      await enableAlert();
      const unit = await unitFor("bag", "BAG-1");
      await injectDrift(unit.id, 4);

      const result = await runCommerceOpsAlerts();
      expect(result.stockDrift).toBe(1);
      // The sweep is a smoke alarm, not a fire brigade.
      expect(await ledgerBalanceOf(unit.id)).toBe(1);
      expect(
        (await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } })).quantity,
      ).toBe(4);

      const [call] = driftCalls();
      expect(call?.payload).toMatchObject({
        code: "BAG-1",
        cached: "4",
        ledger: "1",
        drift: "+3",
      });
    });
  });
});
