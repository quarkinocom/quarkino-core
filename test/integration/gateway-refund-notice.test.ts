import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  documentRenderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));
const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  cancelPaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_x"),
  refundPaymentIntent: vi.fn(),
}));
vi.mock("../../src/lib/stripe/stripe.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/stripe/stripe.js")>()),
  ...mockStripe,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { takeForAnOrder } = await import("../../src/services/checkout/stripe-webhook.service.js");
const { recordGatewayRefundNotice, refundOrderPayment } =
  await import("../../src/services/order/refund-claim.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * A refund the gateway announces in a notice, made from its dashboard or by a
 * dispute (`charge.refunded`), and a refund of ours that the gateway announces
 * too.
 *
 * 🔴 THE DEFECT. A notice for a part raised `refundedCents` and wrote no
 * attempt; a notice for the whole moved the order to refunded and left
 * `refundedCents` where it was. An order of €100 refunded in full from the
 * dashboard, €30 first and then the rest, said €30 refunded, and the sales and
 * tax reports counted the other €70 as income. The €30 had no attempt, so the
 * reports could not date it either.
 *
 * Every report here forces `refresh: "hard"`, so nothing passes on an answer
 * cached before the fixture existed.
 */
describe("a refund the gateway announces is counted once, at its own figure", () => {
  let app: FastifyInstance;
  let actor: { id: string; organizationId: string; grants: string[] };

  const WINDOW = { from: "2026-03-01", to: "2026-05-31" };
  const PAID_AT = new Date(Date.UTC(2026, 2, 10));
  const REFUNDED_AT = new Date(Date.UTC(2026, 3, 20));

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
    await seedOrderWorkflowForTest();
    await seedSellerIdentity();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    vi.clearAllMocks();
    mockStripe.refundPaymentIntent.mockResolvedValue("re_ours");
    const user = await prisma.user.create({
      data: { email: `reporter-${Math.random().toString(36).slice(2, 10)}@x.com`, role: "ADMIN" },
    });
    actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID, grants: ["orders.report"] };
  });

  /** A €100 card order, two lines of €60 and €40, paid in March, by Stripe. */
  async function paidOrder(number: string, walletAppliedCents = 0) {
    const order = await makeFiscalOrder({
      number,
      email: `${number}@example.test`,
      paidAt: PAID_AT,
      lines: [
        { title: "Tote", unitPriceMinor: 60_00, netMinor: 49_18, taxMinor: 10_82 },
        { title: "Strap", unitPriceMinor: 40_00, netMinor: 32_79, taxMinor: 7_21 },
      ],
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "paid", paymentProviderKey: "stripe", walletAppliedCents },
    });
    return order;
  }

  /** What Stripe's `charge.refunded` carries: the charge's refunded total so far. */
  const notice = (paymentIntentId: string, amountMinor?: number) =>
    takeForAnOrder({
      providerKey: "stripe",
      kind: "refunded",
      providerRef: paymentIntentId,
      metadata: {},
      amountMinor: amountMinor ?? null,
      currencyCode: "EUR",
    } as unknown as Parameters<typeof takeForAnOrder>[0]);

  const row = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  const attempts = (orderId: string) =>
    prisma.orderRefundAttempt.findMany({
      where: { orderId },
      orderBy: { claimedAt: "asc" },
      select: {
        outcome: true,
        amountMinor: true,
        refundedBeforeMinor: true,
        providerKey: true,
        providerRef: true,
        refundRef: true,
        refundRefSource: true,
        answeredAt: true,
      },
    });
  const counted = async (orderId: string) => {
    const [order, rows] = await Promise.all([row(orderId), attempts(orderId)]);
    return {
      paymentStatus: order.paymentStatus,
      stateKey: order.stateKey,
      refundedCents: order.refundedCents,
      attempts: rows.map((a) => [a.outcome, a.amountMinor, a.refundRefSource]),
    };
  };

  /** A promise someone else settles: the two sides of a rendezvous. */
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    return { promise, resolve };
  }

  describe("from the gateway's dashboard", () => {
    it("🔴 a part, then the rest: the order says all of it was refunded, each part an attempt", async () => {
      const order = await paidOrder("ORD-N-1");
      await notice(order.paymentIntentId!, 30_00);
      expect(await counted(order.id)).toEqual({
        paymentStatus: "PAID",
        stateKey: "paid",
        refundedCents: 30_00,
        attempts: [["SUCCEEDED", 30_00, "NOTICE"]],
      });

      await notice(order.paymentIntentId!, 100_00);
      expect(await counted(order.id)).toEqual({
        paymentStatus: "REFUNDED",
        stateKey: "refunded",
        refundedCents: 100_00,
        attempts: [
          ["SUCCEEDED", 30_00, "NOTICE"],
          ["SUCCEEDED", 70_00, "NOTICE"],
        ],
      });
      // A notice's attempt is the gateway's word, answered when it was written,
      // against the payment it refunded; the notice names no refund of its own.
      const [first, second] = await attempts(order.id);
      expect(first).toMatchObject({
        refundedBeforeMinor: 0,
        providerKey: "stripe",
        providerRef: order.paymentIntentId,
        refundRef: null,
      });
      expect(first!.answeredAt).toBeInstanceOf(Date);
      expect(second!.refundedBeforeMinor).toBe(30_00);
    });

    it("🔴 the whole at once, with no amount named: all of the card's part", async () => {
      const order = await paidOrder("ORD-N-2");
      await notice(order.paymentIntentId!);
      expect(await counted(order.id)).toEqual({
        paymentStatus: "REFUNDED",
        stateKey: "refunded",
        refundedCents: 100_00,
        attempts: [["SUCCEEDED", 100_00, "NOTICE"]],
      });
    });

    it("the whole is the card's part: the wallet's part never reached the gateway", async () => {
      const order = await paidOrder("ORD-N-3", 20_00);
      await notice(order.paymentIntentId!);
      expect(await counted(order.id)).toMatchObject({
        paymentStatus: "REFUNDED",
        refundedCents: 80_00,
        attempts: [["SUCCEEDED", 80_00, "NOTICE"]],
      });
    });

    it("a notice repeated, or one that arrives late, writes nothing and never lowers the total", async () => {
      const order = await paidOrder("ORD-N-4");
      await notice(order.paymentIntentId!, 30_00);
      await notice(order.paymentIntentId!, 30_00);
      await notice(order.paymentIntentId!, 50_00);
      // The 30 arrives again after the 50: it is behind what is counted.
      await notice(order.paymentIntentId!, 30_00);
      expect(await counted(order.id)).toMatchObject({
        refundedCents: 50_00,
        attempts: [
          ["SUCCEEDED", 30_00, "NOTICE"],
          ["SUCCEEDED", 20_00, "NOTICE"],
        ],
      });
      // Straight to the writer, past the webhook's own early return: a figure
      // below the total is refused under the lock as well.
      expect(await recordGatewayRefundNotice(order.id, 10_00)).toEqual({
        addedMinor: 0,
        whole: false,
      });
      expect((await row(order.id)).refundedCents).toBe(50_00);
    });

    it("a figure larger than the charge is counted up to the charge, never past it", async () => {
      const order = await paidOrder("ORD-N-5");
      await notice(order.paymentIntentId!, 150_00);
      expect(await counted(order.id)).toMatchObject({
        paymentStatus: "REFUNDED",
        refundedCents: 100_00,
        attempts: [["SUCCEEDED", 100_00, "NOTICE"]],
      });
    });
  });

  describe("a refund of ours, which the gateway announces as well", () => {
    it("🔴 announced while our call is still at the gateway (PENDING): counted once", async () => {
      const order = await paidOrder("ORD-N-6");
      // The rendezvous: the gateway call holds until the notice is in.
      const atGateway = deferred();
      const release = deferred();
      mockStripe.refundPaymentIntent.mockImplementation(async () => {
        atGateway.resolve();
        await release.promise;
        return "re_ours";
      });
      const ours = refundOrderPayment(order.id, 30_00);
      await atGateway.promise;

      // The claim committed before the gateway was called, so it is counted
      // and its attempt is PENDING when the gateway's own notice arrives.
      await notice(order.paymentIntentId!, 30_00);
      expect(await counted(order.id)).toMatchObject({
        refundedCents: 30_00,
        attempts: [["PENDING", 30_00, null]],
      });

      release.resolve();
      await ours;
      expect(await counted(order.id)).toMatchObject({
        paymentStatus: "PAID",
        refundedCents: 30_00,
        attempts: [["SUCCEEDED", 30_00, "GATEWAY"]],
      });
    });

    it("🔴 announced after our call never heard back (ERROR): counted once, left to the resolver", async () => {
      const order = await paidOrder("ORD-N-7");
      // What `fetch` rejecting looks like: a TypeError carrying a system code.
      const timeout = new TypeError("fetch failed");
      (timeout as { cause?: unknown }).cause = { code: "UND_ERR_CONNECT_TIMEOUT" };
      mockStripe.refundPaymentIntent.mockRejectedValue(timeout);
      await expect(refundOrderPayment(order.id, 30_00)).rejects.toThrow("fetch failed");
      expect(await counted(order.id)).toMatchObject({
        refundedCents: 30_00,
        attempts: [["ERROR", 30_00, null]],
      });

      // The notice names the charge's total and no refund, so it cannot say
      // that the ERROR attempt is the one that went through: the attempt stays
      // for the person who resolves it, and nothing is counted twice.
      await notice(order.paymentIntentId!, 30_00);
      expect(await counted(order.id)).toMatchObject({
        refundedCents: 30_00,
        attempts: [["ERROR", 30_00, null]],
      });

      // More than is counted is a refund nobody here made: only that excess.
      await notice(order.paymentIntentId!, 45_00);
      expect(await counted(order.id)).toMatchObject({
        refundedCents: 45_00,
        attempts: [
          ["ERROR", 30_00, null],
          ["SUCCEEDED", 15_00, "NOTICE"],
        ],
      });
    });

    it("our refund of the whole card part, announced: the order moves to refunded with nothing added", async () => {
      const order = await paidOrder("ORD-N-8");
      await refundOrderPayment(order.id);
      expect((await row(order.id)).refundedCents).toBe(100_00);
      await notice(order.paymentIntentId!, 100_00);
      expect(await counted(order.id)).toEqual({
        paymentStatus: "REFUNDED",
        stateKey: "refunded",
        refundedCents: 100_00,
        attempts: [["SUCCEEDED", 100_00, "GATEWAY"]],
      });
      // And nothing was sent to the gateway a second time.
      expect(mockStripe.refundPaymentIntent).toHaveBeenCalledTimes(1);
    });
  });

  describe("what reads the refunded total", () => {
    const report = (key: string) =>
      runReport({ key, ...WINDOW, granularity: "month", filters: {}, refresh: "hard" }, actor);
    const sum = (rows: Record<string, unknown>[], column: string) =>
      rows.reduce((total, r) => total + ((r[column] as number) ?? 0), 0);
    const dateTheRefundsAt = (orderId: string, at: Date) =>
      prisma.orderRefundAttempt.updateMany({
        where: { orderId },
        data: { claimedAt: at, answeredAt: at },
      });

    it("🔴 the sales and tax reports take the whole refund off the income, dated", async () => {
      const order = await paidOrder("ORD-N-9");
      await notice(order.paymentIntentId!, 30_00);
      await notice(order.paymentIntentId!, 100_00);
      await dateTheRefundsAt(order.id, REFUNDED_AT);

      const tax = await report("tax.vat_by_period");
      expect(sum(tax.rows as Record<string, unknown>[], "refundedMinor")).toBe(100_00);
      expect(tax.meta).toMatchObject({ refundedMinor: 100_00, undatedRefundedMinor: 0 });

      const sales = await report("commerce.sales_by_period");
      expect(sum(sales.rows as Record<string, unknown>[], "refundedMinor")).toBe(100_00);
      expect(sales.meta).toMatchObject({ refundedMinor: 100_00, undatedRefundedMinor: 0 });
    });

    it("🔴 a dashboard refund issues no credit note, neither a second one nor one of its own", async () => {
      const order = await paidOrder("ORD-N-10");
      const invoice = await prisma.$transaction((tx) =>
        issueInvoiceForOrder(tx, order, { at: PAID_AT, effectiveAt: PAID_AT }),
      );
      expect(invoice).not.toBeNull();
      const notes = () =>
        prisma.legalDocument.count({ where: { orderId: order.id, kind: "CREDIT_NOTE" } });
      expect(await notes()).toBe(0);

      await notice(order.paymentIntentId!, 30_00);
      expect(await notes()).toBe(0);
      await notice(order.paymentIntentId!, 100_00);
      expect(await notes()).toBe(0);
      // The money is counted all the same: the order says all of it came back.
      expect((await row(order.id)).refundedCents).toBe(100_00);
    });
  });
});
