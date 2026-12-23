import { Readable } from "node:stream";
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { memoryPutStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/** The CSV download writes its file through the media storage. */
const objects = new Map<string, Buffer>();
const storage = {
  putStream: memoryPutStream(objects),
  getObject: (key: string) =>
    Promise.resolve({
      body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
      contentLength: objects.get(key)?.length,
    }),
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;
vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { raiseClaim, decideClaimItem } =
  await import("../../src/services/order/claim/claim.service.js");
const { transitionClaim } =
  await import("../../src/services/order/claim/claim-transition.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { refundOrderPayment } = await import("../../src/services/order/refund-claim.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { asAdmin } = await import("../helpers/actors.js");

import type {
  PaymentProvider,
  PaymentRefundInput,
} from "../../src/services/payments/providers/types.js";

/**
 * A refund issued through a CLAIM is visible in the money reports (#963).
 *
 * 🔴 THE DEFECT. Both aggregators dated a refund from an `OrderEvent` of type
 * `refunded`, and exactly one thing writes that event — the order workflow's own
 * `refund` transition. The claim path calls `refundOrderPayment` directly and
 * writes no event, so a claim-issued refund had NO DATE, fell into no period,
 * and was dropped from `refundedMinor` in the row and in the totals.
 *
 * The consequence is not cosmetic. `tax.vat_by_period` is what a VAT return is
 * filed from, and a refund missing from it means the tax on that refund is
 * **declared as owed when it is not**. The error is one-directional: it can only
 * ever overstate the tax, never understate it, and it is silent — the report is
 * internally consistent and reconciles with itself.
 *
 * The repair reads `OrderRefundAttempt` instead, which BOTH paths write inside
 * the same locked transaction that increments `refundedCents`. So the money and
 * its date cannot disagree, and there is one row per refund rather than one date
 * per order.
 *
 * Every case forces `refresh: "hard"`, so nothing here can pass on a cached
 * answer computed before the fixture existed (AC6).
 */
describe("a claim refund appears in the money reports (#963)", () => {
  let app: FastifyInstance;
  let actor: { id: string; organizationId: string; grants: string[] };
  let refunds: PaymentRefundInput[] = [];

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
    refund: (input) => {
      refunds.push(input);
      return Promise.resolve({ kind: "gateway" as const, ref: `re_${refunds.length}` });
    },
  };

  /** A closed window, so nothing depends on today's date. */
  const WINDOW = { from: "2026-03-01", to: "2026-05-31" };
  const PAID_AT = new Date(Date.UTC(2026, 2, 10));

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    refunds = [];
    addTestPaymentProvider(fake);
    vi.clearAllMocks();
    const user = await prisma.user.create({
      data: { email: `reporter-${Math.random().toString(36).slice(2, 10)}@x.com`, role: "ADMIN" },
    });
    actor = {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: ["orders.report"],
    };
  });

  afterEach(() => removeTestPaymentProvider("fake"));

  const report = (key: string) =>
    runReport({ key, ...WINDOW, granularity: "month", filters: {}, refresh: "hard" }, actor);

  /** A €100 card order of two lines — €60 and €40 — paid in March. */
  async function paidOrder(number: string) {
    const user = await prisma.user.create({ data: { email: `${number}@example.test` } });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      paidAt: PAID_AT,
      lines: [
        { title: "Tote", unitPriceMinor: 60_00, netMinor: 49_18, taxMinor: 10_82 },
        { title: "Strap", unitPriceMinor: 40_00, netMinor: 32_79, taxMinor: 7_21 },
      ],
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "delivered", paymentProviderKey: "fake" },
    });
    // A `withdrawal` claim needs a COMPLETED order delivered inside the
    // reason's deadline, so delivery is dated NOW — the report window is a
    // closed one in the past, and the refund is moved into it afterwards by
    // `dateTheRefundsAt`. Dating the delivery into the window instead would
    // close the withdrawal period and the claim could not be raised at all.
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });
    return { user, order: (await findOrderById(order.id))! };
  }

  /** Raise a claim on the €60 line and take it all the way to `finalised`. */
  async function refundThroughAClaim(orderId: string, userId: string, lineId: string) {
    const claim = await raiseClaim(userId, {
      orderId,
      reasonKey: "withdrawal",
      items: [{ orderLineId: lineId, quantity: 1 }],
    });
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
    const stored = await prisma.claim.findUniqueOrThrow({
      where: { id: claim.id },
      include: { items: true },
    });
    await decideClaimItem(claim.id, {
      organizationId: ROOT_ORGANIZATION_ID,
      orgScope: "own_org" as const,
      claimItemId: stored.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: userId,
    });
    await transitionClaim(claim.id, "inspected", { kind: "system", reason: "t" }, {});
    await transitionClaim(claim.id, "finalised", { kind: "system", reason: "t" }, {});
    return claim;
  }

  /** Move an order's refund attempts to a chosen date, as a real one would carry. */
  async function dateTheRefundsAt(orderId: string, at: Date) {
    await prisma.orderRefundAttempt.updateMany({
      where: { orderId },
      data: { claimedAt: at, answeredAt: at },
    });
  }

  const sum = (rows: Record<string, unknown>[], column: string) =>
    rows.reduce((total, row) => total + ((row[column] as number) ?? 0), 0);

  // --- AC1 + AC2 ------------------------------------------------------------

  it("🔴 AC1/AC2 — the tax and sales reports both carry it, in the row and in the totals", async () => {
    const { user, order } = await paidOrder("ORD-963-1");
    await refundThroughAClaim(order.id, user.id, order.lines[0]!.id);
    await dateTheRefundsAt(order.id, new Date(Date.UTC(2026, 3, 20)));

    // The claim really did move money at the gateway, and really did land on
    // the order. Without this the rest of the case could pass against a fixture
    // that refunded nothing.
    expect(refunds).toHaveLength(1);
    const refunded = (await prisma.order.findUniqueOrThrow({ where: { id: order.id } }))
      .refundedCents;
    expect(refunded).toBe(60_00);
    // And the claim path writes NO `refunded` order event — the thing the old
    // report was reading. This is the defect's cause, asserted so a later change
    // that starts writing one does not quietly make this file pass for the
    // wrong reason.
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "refunded" } })).toBe(
      0,
    );

    const tax = await report("tax.vat_by_period");
    expect(sum(tax.rows as Record<string, unknown>[], "refundedMinor")).toBe(60_00);
    expect((tax.meta as { refundedMinor: number }).refundedMinor).toBe(60_00);

    const sales = await report("commerce.sales_by_period");
    expect(sum(sales.rows as Record<string, unknown>[], "refundedMinor")).toBe(60_00);
    expect((sales.meta as { refundedMinor: number }).refundedMinor).toBe(60_00);

    // The issue named two reports. This third one had the same defect from the
    // same source and is repaired with them.
    const revenue = await report("commerce.revenue_over_time");
    expect(sum(revenue.rows as Record<string, unknown>[], "refundedMinor")).toBe(60_00);
  });

  it("🔴 AC2 — the CSV an accountant downloads carries the corrected figure", async () => {
    const { user, order } = await paidOrder("ORD-963-2");
    await refundThroughAClaim(order.id, user.id, order.lines[0]!.id);
    await dateTheRefundsAt(order.id, new Date(Date.UTC(2026, 3, 20)));

    // Through the real download, not through the aggregator: an accountant reads
    // the file. A repair that reached the JSON and not the export would be
    // invisible exactly where it matters most.
    const cookie = (await asAdmin(app)).cookie;
    const res = await app.inject({
      method: "GET",
      url: `/admin/reports/tax.vat_by_period?from=2026-03-01&to=2026-05-31&granularity=month&refresh=hard&format=csv`,
      headers: { cookie },
    });
    expect(res.statusCode, res.body.slice(0, 400)).toBe(200);
    const rows = res.body
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\r\n")
      .map((line) => line.split(","));
    const column = rows[0]!.indexOf("Refunded");
    expect(column, "the export must still have a Refunded column").toBeGreaterThan(-1);
    const refunded = rows.slice(1).reduce((total, row) => total + Number(row[column]), 0);
    expect(refunded).toBe(60_00);
  });

  // --- AC3 ------------------------------------------------------------------

  it("AC3 — a refund through the order workflow's own path is unchanged", async () => {
    const { order } = await paidOrder("ORD-963-3");
    // The other path, driven directly through the function both transitions
    // use. The repair must not move the date of the path that already worked.
    await refundOrderPayment(order.id, 25_00);
    const at = new Date(Date.UTC(2026, 3, 15));
    await dateTheRefundsAt(order.id, at);

    const tax = await report("tax.vat_by_period");
    const april = (tax.rows as Record<string, unknown>[]).filter((r) => r.period === "2026-04");
    expect(sum(april, "refundedMinor")).toBe(25_00);
    // And it is NOT in the sale's own period, which is the rule that already
    // held and is the one most easily broken by a change of source.
    const march = (tax.rows as Record<string, unknown>[]).filter((r) => r.period === "2026-03");
    expect(sum(march, "refundedMinor")).toBe(0);
  });

  // --- AC4 ------------------------------------------------------------------

  it("🔴 AC4 — two refunds in two periods land in their own periods", async () => {
    const { order } = await paidOrder("ORD-963-4");
    await refundOrderPayment(order.id, 30_00);
    await dateTheRefundsAt(order.id, new Date(Date.UTC(2026, 3, 5)));
    await refundOrderPayment(order.id, 20_00);
    // Only the second attempt is still on its default date; the first was moved
    // above, so this names the newer one alone.
    await prisma.orderRefundAttempt.updateMany({
      where: { orderId: order.id, amountMinor: 20_00 },
      data: {
        claimedAt: new Date(Date.UTC(2026, 4, 5)),
        answeredAt: new Date(Date.UTC(2026, 4, 5)),
      },
    });

    // 🔴 This is what the single `refundAt` could not express at all. The old
    // shape carried ONE date for an order, so both refunds landed in the later
    // period — €50 in May and nothing in April — and the aggregator documented
    // that as a limitation rather than a defect. One row per refund removes it.
    const tax = await report("tax.vat_by_period");
    const rows = tax.rows as Record<string, unknown>[];
    expect(
      sum(
        rows.filter((r) => r.period === "2026-04"),
        "refundedMinor",
      ),
    ).toBe(30_00);
    expect(
      sum(
        rows.filter((r) => r.period === "2026-05"),
        "refundedMinor",
      ),
    ).toBe(20_00);
    expect((tax.meta as { refundedMinor: number }).refundedMinor).toBe(50_00);

    const sales = await report("commerce.sales_by_period");
    const salesRows = sales.rows as Record<string, unknown>[];
    expect(
      sum(
        salesRows.filter((r) => r.period === "2026-04"),
        "refundedMinor",
      ),
    ).toBe(30_00);
    expect(
      sum(
        salesRows.filter((r) => r.period === "2026-05"),
        "refundedMinor",
      ),
    ).toBe(20_00);
  });

  // --- AC5 ------------------------------------------------------------------

  it("🔴 AC5 — refunded money with no attributable date is REPORTED, never silently zero", async () => {
    const { order } = await paidOrder("ORD-963-5");
    // An order refunded before `OrderRefundAttempt` existed, or corrected by
    // hand: the money is on the order and no row can date it. The old shape
    // dropped it from every period and said nothing, which in a VAT return is
    // not a small error but an invisible one.
    await prisma.order.update({ where: { id: order.id }, data: { refundedCents: 17_00 } });
    expect(await prisma.orderRefundAttempt.count({ where: { orderId: order.id } })).toBe(0);

    const tax = await report("tax.vat_by_period");
    const meta = tax.meta as { refundedMinor: number; undatedRefundedMinor: number };
    // Undated money is not put in an arbitrary period — that would be a
    // different silent error — so the periodised figure is still 0.
    expect(sum(tax.rows as Record<string, unknown>[], "refundedMinor")).toBe(0);
    expect(meta.refundedMinor).toBe(0);
    // But it is on the report, where somebody can act on it.
    expect(meta.undatedRefundedMinor).toBe(17_00);

    const sales = await report("commerce.sales_by_period");
    expect((sales.meta as { undatedRefundedMinor: number }).undatedRefundedMinor).toBe(17_00);
    const revenue = await report("commerce.revenue_over_time");
    expect((revenue.meta as { undatedRefundedMinor: number }).undatedRefundedMinor).toBe(17_00);
  });

  it("AC5 — a fully dated window reports zero undated money", async () => {
    // The control. `undatedRefundedMinor` reporting a number is worth nothing
    // unless it can also report none; a figure that is always positive would
    // satisfy the case above and mean nothing.
    const { user, order } = await paidOrder("ORD-963-6");
    await refundThroughAClaim(order.id, user.id, order.lines[0]!.id);
    await dateTheRefundsAt(order.id, new Date(Date.UTC(2026, 3, 20)));

    const tax = await report("tax.vat_by_period");
    const meta = tax.meta as { refundedMinor: number; undatedRefundedMinor: number };
    expect(meta.refundedMinor).toBe(60_00);
    expect(meta.undatedRefundedMinor).toBe(0);
  });

  it("AC5 — a released claim is neither counted nor reported as undated", async () => {
    // A FAILED attempt gave its claim back, so `refundedCents` came down with
    // it. It must leave no trace in either figure: counting it would invent
    // money that never left, and reporting it as undated would raise an alarm
    // about a refund that was correctly refused.
    const { order } = await paidOrder("ORD-963-7");
    await refundOrderPayment(order.id, 15_00);
    await prisma.orderRefundAttempt.updateMany({
      where: { orderId: order.id },
      data: { outcome: "FAILED" },
    });
    await prisma.order.update({ where: { id: order.id }, data: { refundedCents: 0 } });

    const tax = await report("tax.vat_by_period");
    const meta = tax.meta as { refundedMinor: number; undatedRefundedMinor: number };
    expect(meta.refundedMinor).toBe(0);
    expect(meta.undatedRefundedMinor).toBe(0);
  });
});
