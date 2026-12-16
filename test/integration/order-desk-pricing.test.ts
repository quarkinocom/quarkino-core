import { makeCoupon } from "../helpers/coupons.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { rootReach } = await import("../helpers/access.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { recomputeDraft, couponDiscountCentsOf } =
  await import("../../src/services/order/order-desk.service.js");

/**
 * M39 T39.3 — the adjustment and the override.
 *
 * Two instruments that are constantly conflated. The tests that matter are the
 * ones about MONEY RECONCILING: whatever an operator does, the lines have to
 * sum to the order to the cent, for every awkward amount anyone can think of.
 */
describe("discretionary pricing (M39 T39.3)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let customerId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await bustCurrencyCache();
    await bustSaleRules();

    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
      },
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const reduced = await prisma.taxClass.create({ data: { key: "reduced", name: "Reduced" } });
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.createMany({
      data: [
        {
          taxClassId: standard.id,
          taxZoneId: zone.id,
          name: "VAT 22%",
          components: [{ key: "vat", label: "VAT", percent: 22 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
        {
          taxClassId: reduced.id,
          taxZoneId: zone.id,
          name: "VAT 10%",
          components: [{ key: "vat", label: "VAT", percent: 10 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
      ],
    });
    await bustCurrencyCache();
    await bustSaleRules();

    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const customer = await prisma.user.create({ data: { email: "buyer@x.com" } });
    customerId = customer.id;
  });

  const H = () => ({ cookie: adminCookie });

  /**
   * The headers a MUTATING desk call needs (M39 T39.1i): the admin cookie plus
   * the version the caller has read, as `If-Match`. Read from the row rather
   * than threaded through the test, so a test never accidentally asserts on a
   * version it invented.
   */
  const M = async (orderId: string) => ({
    ...H(),
    "if-match": String((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version),
  });
  let nextSlug = 0;

  async function makePiece(priceCents: number): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: priceCents, availability: "in_stock", product_kind: "SERVICE" },
      },
    });
    return entry.id;
  }

  async function openDraft(prices: number[]) {
    const ids = await Promise.all(prices.map((price) => makePiece(price)));
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customerId, lines: ids.map((productEntryId) => ({ productEntryId })) },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order;
  }

  const adjust = async (id: string, body: Record<string, unknown>) =>
    app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${id}/adjustment`,
      headers: await M(id),
      payload: body,
    });
  const override = async (id: string, lineId: string, body: Record<string, unknown>) =>
    app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${id}/lines/${lineId}/price`,
      headers: await M(id),
      payload: body,
    });

  async function rows(orderId: string) {
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { lines: { orderBy: { id: "asc" } } },
    });
    return {
      order,
      lineNet: order.lines.reduce((s, l) => s + (l.netCents ?? 0), 0),
      lineTax: order.lines.reduce((s, l) => s + (l.taxCents ?? 0), 0),
    };
  }

  it("AC1 — the discretionary slice is separable from what a code took off", async () => {
    const draft = await openDraft([100000]);
    await makeCoupon({
      data: {
        code: "TEN",
        isActive: true,
        rules: [{ type: "PERCENTAGE", config: { percent: 10 } }],
      },
    });
    await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/coupons`,
      headers: await M(draft.id),
      payload: { code: "TEN" },
    });

    const res = await adjust(draft.id, { amountCents: 5000, reason: "Long-standing client." });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const { order } = await rows(draft.id);
    // The code took €100, the operator took €50, and the two are told apart.
    expect(order.discountCents).toBe(15000);
    expect(order.manualDiscountCents).toBe(5000);
    expect(couponDiscountCentsOf(order)).toBe(10000);
    expect(order.manualDiscountReason).toBe("Long-standing client.");
    expect(order.manualDiscountBy).not.toBeNull();
    expect(order.totalCents).toBe(85000);
  });

  it("AC2 — a line override keeps the catalogue price readable beside it", async () => {
    const draft = await openDraft([120000]);
    const lineId = draft.lines[0].id;

    const res = await override(draft.id, lineId, {
      unitPriceCents: 99000,
      reason: "Matched a competitor's quote.",
    });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const { order } = await rows(draft.id);
    const line = order.lines[0]!;
    expect(line.overriddenUnitPriceCents).toBe(99000);
    // …and what the catalogue said is still there.
    expect(line.unitPriceCents).toBe(120000);
    expect(line.overrideReason).toBe("Matched a competitor's quote.");
    expect(order.totalCents).toBe(99000);

    // Null puts it back.
    const cleared = await override(draft.id, lineId, { unitPriceCents: null });
    expect(cleared.statusCode).toBe(200);
    const after = await rows(draft.id);
    expect(after.order.lines[0]?.overriddenUnitPriceCents).toBeNull();
    expect(after.order.totalCents).toBe(120000);
  });

  it("AC5 — a percentage is stored RESOLVED, not re-applied against a moved base", async () => {
    const draft = await openDraft([100000]);
    const res = await adjust(draft.id, { percent: 10, reason: "Goodwill." });
    expect(res.statusCode).toBe(200);
    expect((await rows(draft.id)).order.manualDiscountCents).toBe(10000);

    // The basket grows. The agreed amount does NOT — the operator said "€100
    // off", not "10% of whatever this becomes".
    const extra = await makePiece(50000);
    await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/lines`,
      headers: await M(draft.id),
      payload: { productEntryId: extra },
    });
    const { order } = await rows(draft.id);
    expect(order.manualDiscountCents).toBe(10000);
    expect(order.subtotalCents).toBe(150000);
    expect(order.totalCents).toBe(140000);
  });

  it("AC1/AC2 (T39.3b) — an awkward-amount corpus reconciles to the cent, every time", async () => {
    // Deliberately awkward: prime totals, three-way splits of odd cents, and
    // percentages that produce repeating fractions. Convenient numbers hide
    // exactly the bug this exists to prevent.
    const CORPUS: { prices: number[]; discount: number }[] = [
      { prices: [10007], discount: 3331 },
      { prices: [10007, 20011, 30013], discount: 1 },
      { prices: [10007, 20011, 30013], discount: 33331 },
      { prices: [333, 333, 333], discount: 1 },
      { prices: [333, 333, 333], discount: 999 },
      { prices: [1, 1, 1], discount: 1 },
      { prices: [99999, 1], discount: 50000 },
      { prices: [7, 11, 13, 17, 19], discount: 23 },
    ];

    for (const [index, testCase] of CORPUS.entries()) {
      const draft = await openDraft(testCase.prices);
      const res = await adjust(draft.id, {
        amountCents: testCase.discount,
        reason: `corpus ${index}`,
      });
      expect([index, res.statusCode]).toEqual([index, 200]);

      const { order, lineNet, lineTax } = await rows(draft.id);
      const subtotal = testCase.prices.reduce((a, b) => a + b, 0);
      const expectedDiscount = Math.min(testCase.discount, subtotal);

      // Every one of these has to hold for every case, or an invoice does not
      // reconcile: the discount is what was asked for (or the whole basket),
      // the total is the arithmetic, and the LINES add back up to the order.
      expect([index, order.subtotalCents]).toEqual([index, subtotal]);
      expect([index, order.discountCents]).toEqual([index, expectedDiscount]);
      expect([index, order.manualDiscountCents]).toEqual([index, expectedDiscount]);
      expect([index, order.totalCents]).toEqual([index, subtotal - expectedDiscount]);
      expect([index, lineNet + lineTax]).toEqual([index, order.totalCents]);
      expect([index, order.netCents + order.vatCents]).toEqual([index, order.totalCents]);
    }
  });

  it("AC6 — a discount larger than the basket clamps, and never goes negative", async () => {
    const draft = await openDraft([10000]);
    const res = await adjust(draft.id, { amountCents: 999_999, reason: "Written off." });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const { order, lineNet, lineTax } = await rows(draft.id);
    expect(order.totalCents).toBe(0);
    // The COLUMN says what was taken, not what was asked for.
    expect(order.manualDiscountCents).toBe(10000);
    expect(order.discountCents).toBe(10000);
    expect(lineNet + lineTax).toBe(0);
  });

  it("AC3 (T39.3b) — an override recalculates only its own line", async () => {
    const draft = await openDraft([100000, 50000]);
    const before = await rows(draft.id);
    const untouched = before.order.lines[1]!;

    await override(draft.id, before.order.lines[0]!.id, {
      unitPriceCents: 80000,
      reason: "Agreed.",
    });

    const after = await rows(draft.id);
    expect(after.order.lines[1]).toMatchObject({
      netCents: untouched.netCents,
      taxCents: untouched.taxCents,
    });
    expect(after.order.totalCents).toBe(130000);
    expect(after.lineNet + after.lineTax).toBe(after.order.totalCents);
  });

  it("AC8 (T39.3b) — the order's lines are read in a DECLARED order", async () => {
    // The repeatability test below cannot catch this one. An allocation is
    // stable for any consistent ordering, and Prisma leaves an unordered
    // relation to Postgres — which is free to return the rows differently
    // between processes, after a VACUUM, or once the table grows past a seq
    // scan. `Money.allocate` places its remainder by POSITION, so an unordered
    // read produces a different (still summing, still correct) allocation on
    // different days, and nobody would ever trace that back to a missing
    // `orderBy`. So the guard is structural: the include must declare one.
    const source = await readFile(
      join(import.meta.dirname, "../../src/repositories/order/order.repository.ts"),
      "utf8",
    );
    expect(source).toMatch(/lines:\s*\{\s*orderBy:/);
  });

  it("AC8 (T39.3b) — the same inputs allocate identically, every time", async () => {
    const draft = await openDraft([10007, 20011, 30013]);
    await adjust(draft.id, { amountCents: 33331, reason: "repeatability" });

    const first = (await rows(draft.id)).order.lines.map((l) => [l.id, l.netCents, l.taxCents]);
    // Recomputing is what an operator triggers by looking at the draft. It must
    // land on the same allocation — an allocation that depends on the order
    // rows come back in produces different totals on different days.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await recomputeDraft(draft.id, rootReach());
      const again = (await rows(draft.id)).order.lines.map((l) => [l.id, l.netCents, l.taxCents]);
      expect(again).toEqual(first);
    }
  });

  it("AC7 (T39.3a) — the adjustment and the override stay distinct instruments", async () => {
    const draft = await openDraft([100000]);
    await adjust(draft.id, { amountCents: 10000, reason: "Order-level." });
    await override(draft.id, draft.lines[0].id, {
      unitPriceCents: 90000,
      reason: "Line-level.",
    });

    const { order } = await rows(draft.id);
    // The override changed what the LINE costs; the adjustment still takes its
    // own amount off the whole order. Neither absorbed the other.
    expect(order.subtotalCents).toBe(90000);
    expect(order.manualDiscountCents).toBe(10000);
    expect(order.totalCents).toBe(80000);
    expect(order.lines[0]?.overriddenUnitPriceCents).toBe(90000);
    expect(order.lines[0]?.unitPriceCents).toBe(100000);
  });

  it("AC9 (T39.3c) — a reason is mandatory, and refused at the SERVICE", async () => {
    const draft = await openDraft([100000]);
    const missing = await adjust(draft.id, { amountCents: 5000 });
    expect(missing.statusCode).toBe(400);
    // Whitespace passes the schema and is refused below it, so no caller can
    // reach past a route to get around the rule.
    const blank = await adjust(draft.id, { amountCents: 5000, reason: "   " });
    expect(blank.statusCode).toBe(422);
    expect((await rows(draft.id)).order.manualDiscountCents).toBe(0);
  });

  it("AC5/AC8 (T39.3c) — the capability IS the control, since there is no bound", async () => {
    const draft = await openDraft([100000]);
    const clerk = await prisma.user.create({ data: { email: "clerk@x.com", role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: "desk_only", name: "Desk only", isSystem: false, level: 40 },
    });
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_desk:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });
    const cookie = async () => ({
      ...(await M(draft.id)),
      cookie: `access_token=${app.jwt.sign({ userId: clerk.id })}`,
    });

    const refused = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/adjustment`,
      headers: await cookie(),
      payload: { amountCents: 100, reason: "tiny" },
    });
    expect(refused.statusCode).toBe(403);

    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_discounts:manage" },
    });
    await invalidateUser(clerk.id);

    // …and with it, a very LARGE one succeeds: D39.1 removed the ceiling, so
    // the whole control is who holds this.
    const allowed = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/adjustment`,
      headers: await cookie(),
      payload: { amountCents: 99000, reason: "Owner authorised." },
    });
    expect([allowed.statusCode, allowed.body]).toEqual([200, allowed.body]);
    expect((await rows(draft.id)).order.totalCents).toBe(1000);
  });

  it("AC3 (T39.3c) — every adjustment is audited with the totals before and after", async () => {
    const draft = await openDraft([100000]);
    await adjust(draft.id, { amountCents: 25000, reason: "Damaged box." });

    const rowsFound = await prisma.auditLog.findMany({ where: { action: "order.adjustment" } });
    expect(rowsFound).toHaveLength(1);
    expect(rowsFound[0]?.metadata).toMatchObject({
      fromCents: 0,
      toCents: 25000,
      totalBeforeCents: 100000,
      totalAfterCents: 75000,
      reason: "Damaged box.",
    });
  });

  it("AC4 (T39.3a) — both instruments are frozen onto the finalised order", async () => {
    const draft = await openDraft([100000]);
    await adjust(draft.id, { amountCents: 10000, reason: "Order-level reason." });
    await override(draft.id, draft.lines[0].id, {
      unitPriceCents: 90000,
      reason: "Line-level reason.",
    });
    const finalised = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/finalise`,
      headers: await M(draft.id),
      payload: { consent: { channel: "phone", docVersion: "1.0" } },
    });
    expect([finalised.statusCode, finalised.body]).toEqual([200, finalised.body]);

    const { order } = await rows(draft.id);
    const snapshot = order.rulesSnapshot as {
      discretionary?: {
        manualDiscountMinor: number;
        manualDiscountReason: string;
        overrides: { fromMinor: number; toMinor: number; reason: string }[];
      };
    };
    // An invoice reprinted a year later explains why it is less than the
    // catalogue, without consulting anything that has since moved.
    expect(snapshot.discretionary?.manualDiscountMinor).toBe(10000);
    expect(snapshot.discretionary?.manualDiscountReason).toBe("Order-level reason.");
    expect(snapshot.discretionary?.overrides).toEqual([
      {
        lineId: draft.lines[0].id,
        fromMinor: 100000,
        toMinor: 90000,
        reason: "Line-level reason.",
      },
    ]);
  });

  it("AC10 (T39.3c) — an order nobody negotiated carries no discretionary block", async () => {
    const draft = await openDraft([100000]);
    const finalised = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/finalise`,
      headers: await M(draft.id),
      payload: { consent: { channel: "phone", docVersion: "1.0" } },
    });
    expect(finalised.statusCode).toBe(200);
    const { order } = await rows(draft.id);
    expect((order.rulesSnapshot as { discretionary?: unknown }).discretionary).toBeUndefined();
    expect(order.manualDiscountCents).toBe(0);
  });
});
