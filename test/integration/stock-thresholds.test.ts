import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const notifyMock = vi.hoisted(() => ({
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
const { reserveProduct, markProductSold, restockSoldProduct } =
  await import("../../src/repositories/cart/reservation.repository.js");
const { runCommerceOpsAlerts } = await import("../../src/services/commerce/ops-alerts.service.js");
const { STOCK_LOW_ALERT_KEY } =
  await import("../../src/services/settings/notification-settings.js");

/**
 * Thresholds and low-stock alerts (M38 T38.4a).
 *
 * AC1 is the whole point: an alert per ORDER is noise, and noise gets muted —
 * so the one time it matters, nobody is reading it.
 */
describe("stock thresholds (M38 T38.4a)", () => {
  let productTypeId: string;

  async function product(slug: string) {
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: slug,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000, reference: slug.toUpperCase() },
      },
    });
    return { entry, unit: await ensureImplicitUnit(entry.id) };
  }

  function lowCalls() {
    return notifyMock.notify.mock.calls.filter((call) => call[0] === "commerce.stock.low");
  }

  async function enableAlert() {
    await prisma.setting.create({
      data: {
        key: STOCK_LOW_ALERT_KEY,
        group: "commerce",
        label: "Low stock alert",
        type: "BOOLEAN",
        value: true,
      },
    });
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

  it("behaves exactly as today when thresholds are unset (AC3)", async () => {
    const { entry, unit } = await product("classic");
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } });
    expect(row.lowStockThreshold).toBeNull();
    expect(row.stopSellThreshold).toBeNull();

    // The whole one-of-one lifecycle, unaffected.
    expect(await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000))).not.toBeNull();
    expect(await markProductSold(entry.id)).toBe(true);
    expect(await restockSoldProduct(entry.id)).toBe(true);

    await enableAlert();
    expect((await runCommerceOpsAlerts()).lowStock).toBe(0);
  });

  describe("stop-sell (AC2)", () => {
    it("refuses a reserve at the threshold, at RESERVE and not at checkout", async () => {
      const { entry, unit } = await product("counted");
      // A counted unit with three on the shelf and a floor of three.
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { tracksQuantity: true, quantity: 3, stopSellThreshold: 3 },
      });

      expect(await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000))).toBeNull();
      // Nothing moved: the refusal is the guarded write not matching, so there
      // is no half-done state to tidy up.
      expect(
        (await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } })).availability,
      ).toBe("in_stock");
    });

    it("allows a reserve above the threshold", async () => {
      const { entry, unit } = await product("plenty");
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { tracksQuantity: true, quantity: 4, stopSellThreshold: 3 },
      });
      expect(await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000))).not.toBeNull();
    });

    it("never blocks stock coming BACK", async () => {
      const { entry, unit } = await product("returning");
      await markProductSold(entry.id);
      // A floor set after the sale must not strand the piece in `sold`.
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { stopSellThreshold: 5, quantity: 0 },
      });
      expect(await restockSoldProduct(entry.id)).toBe(true);
    });
  });

  describe("the low-stock alert (AC1, AC4, AC5)", () => {
    it("is silent until an operator switches it on", async () => {
      const { unit } = await product("quiet");
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { quantity: 1, lowStockThreshold: 5, tracksQuantity: true },
      });
      expect((await runCommerceOpsAlerts()).lowStock).toBe(0);
      expect(lowCalls()).toHaveLength(0);
    });

    it("fires ONCE per unit per window, not once per order (AC1)", async () => {
      await enableAlert();
      const { unit } = await product("popular");
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { quantity: 2, lowStockThreshold: 5, tracksQuantity: true },
      });

      // Several sweeps in one day — standing in for the several orders that
      // would each have triggered an alert under a naive implementation.
      const day = new Date("2026-08-30T06:00:00.000Z");
      await runCommerceOpsAlerts(day);
      await runCommerceOpsAlerts(new Date("2026-08-30T12:00:00.000Z"));
      await runCommerceOpsAlerts(new Date("2026-08-30T18:00:00.000Z"));

      const keys = new Set(lowCalls().map((call) => call[2]?.dedupeKey));
      expect(lowCalls()).toHaveLength(3); // notify() called three times...
      expect(keys.size).toBe(1); // ...under ONE key, so one message is sent
    });

    it("announces it afresh when stock recovers and falls again (AC4)", async () => {
      await enableAlert();
      const { unit } = await product("yoyo");
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { quantity: 2, lowStockThreshold: 5, tracksQuantity: true },
      });

      await runCommerceOpsAlerts(new Date("2026-08-30T09:00:00.000Z"));
      // Restocked above the line: nothing to say.
      await prisma.productUnit.update({ where: { id: unit.id }, data: { quantity: 20 } });
      await runCommerceOpsAlerts(new Date("2026-08-31T09:00:00.000Z"));
      expect(lowCalls()).toHaveLength(1);

      // And down again on a later day — a new key, so it is heard again.
      await prisma.productUnit.update({ where: { id: unit.id }, data: { quantity: 1 } });
      await runCommerceOpsAlerts(new Date("2026-09-01T09:00:00.000Z"));
      const keys = new Set(lowCalls().map((call) => call[2]?.dedupeKey));
      expect(lowCalls()).toHaveLength(2);
      expect(keys.size).toBe(2);
    });

    it("uses the existing ops-alert path rather than a second mechanism (AC5)", async () => {
      await enableAlert();
      const { unit } = await product("shared");
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { quantity: 0, lowStockThreshold: 1, tracksQuantity: true, code: "LOW-1" },
      });

      // The same sweep that carries the stale-rate and expiring-tax checks, and
      // the same `notify` + `dedupeKey` mechanism — not a queue of its own.
      const result = await runCommerceOpsAlerts();
      expect(result).toMatchObject({ staleRates: 0, expiringTaxRates: 0, lowStock: 1 });
      expect(lowCalls()[0]?.[1]).toMatchObject({
        code: "LOW-1",
        quantity: "0",
        threshold: "1",
      });
      expect(lowCalls()[0]?.[2]?.dedupeKey).toContain("stock-low:");
    });

    it("🔴 F-472: says nothing about a unit that does not track a quantity, however low its figure", async () => {
      await enableAlert();
      const { unit } = await product("uncounted");
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { quantity: 0, lowStockThreshold: 5, tracksQuantity: false },
      });
      expect((await runCommerceOpsAlerts()).lowStock).toBe(0);
      expect(lowCalls()).toHaveLength(0);
    });

    it("says nothing about a unit still above its threshold", async () => {
      await enableAlert();
      const { unit } = await product("healthy");
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { quantity: 10, lowStockThreshold: 5, tracksQuantity: true },
      });
      expect((await runCommerceOpsAlerts()).lowStock).toBe(0);
    });
  });
});
