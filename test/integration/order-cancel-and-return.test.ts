import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability, giveSystemRole } from "../helpers/actors.js";
import { rootReach } from "../helpers/access.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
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
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { recordOrderPayment, reconcilePaidCents } =
  await import("../../src/services/order/order-payment-record.service.js");
const { cancelMyOrder } = await import("../../src/services/order/order-cancel.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { storeCreditLeft } = await import("../../src/services/order/store-credit-refund.js");
const { takeForAnOrder } = await import("../../src/services/checkout/stripe-webhook.service.js");
const { walletApi } = await import("../../src/modules/wallet/public/index.js");

/**
 * An operator cancels an order (F-199), money taken by hand goes back by hand
 * (F-101), and store credit goes back once (#59).
 */
describe("cancelling an order and giving its money back (#9, #10, #59)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let adminId: string;
  let userId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    mockStripe.refundPaymentIntent.mockResolvedValue({ id: "re_1" });
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    adminId = admin.id;
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    userId = (await prisma.user.create({ data: { email: "buyer@x.com" } })).id;
  });

  async function order(data: Record<string, unknown> = {}): Promise<string> {
    const { id } = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId,
      email: "buyer@x.com",
      subtotalCents: 10000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 10000 }],
    });
    if (Object.keys(data).length > 0) await prisma.order.update({ where: { id }, data });
    return id;
  }
  const CARD = {
    stateKey: "paid",
    paymentStatus: "PAID" as const,
    paymentIntentId: "pi_1",
    paymentProviderKey: "stripe",
  };
  const row = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  const pay = (id: string, amountCents: number) =>
    recordOrderPayment(
      id,
      rootReach(),
      { amountCents, method: "cash" },
      { adminUserId: adminId, capabilities: new Set(["orders:manage"]) },
    );
  const send = (method: string, url: string, payload?: object, as = cookie) =>
    app.inject({
      method: method as "POST",
      url: `/admin/orders/${url}`,
      headers: { cookie: as },
      ...(payload ? { payload } : {}),
    });
  const cancel = (id: string, reason?: string) =>
    send("PATCH", `${id}/status`, { status: "cancelled", ...(reason ? { reason } : {}) });
  const giveBack = (id: string, amountCents: number, more: object = {}) =>
    send("POST", `${id}/payments/returns`, {
      amountCents,
      method: "cash",
      reason: "Changed their mind.",
      ...more,
    });
  const ok = (res: { statusCode: number; body: string }, status = 200) =>
    expect([res.statusCode, res.body]).toEqual([status, res.body]);
  const refusal = (res: { statusCode: number; json: () => { error?: { key?: string } } }) => [
    res.statusCode,
    res.json().error?.key,
  ];
  const sentBack = () =>
    mockStripe.refundPaymentIntent.mock.calls.map((call) => JSON.stringify(call));

  describe("🔴 F-199: an operator cancels", () => {
    it("an unpaid order, with a reason that is kept", async () => {
      const id = await order();
      expect(refusal(await cancel(id))).toEqual([422, "order.cancel_reason_required"]);
      expect(refusal(await cancel(id, "   "))).toEqual([422, "order.cancel_reason_required"]);
      ok(await cancel(id, "Out of stock."));
      expect(await row(id)).toMatchObject({
        stateKey: "cancelled",
        cancelReason: "Out of stock.",
        paymentStatus: "PENDING",
      });
    });

    it("an order paid by card, and the card is refunded", async () => {
      const id = await order(CARD);
      ok(await cancel(id, "Out of stock."));
      expect(sentBack()).toHaveLength(1);
      expect(await row(id)).toMatchObject({ paymentStatus: "REFUNDED", refundedCents: 10000 });
    });

    it("but not a selection of orders at once: a batch does not refund cards", async () => {
      const id = await order(CARD);
      const res = await app.inject({
        method: "POST",
        url: "/admin/bulk/orders",
        headers: { cookie },
        payload: { action: "advance", ids: [id], params: { status: "cancelled" } },
      });
      expect([res.statusCode, res.json().failed], res.body).toEqual([200, 1]);
      expect(sentBack()).toEqual([]);
      expect((await row(id)).stateKey).toBe("paid");
    });
  });

  describe("🔴 F-101: money taken by hand", () => {
    it("is still owed after a cancel, and the order says so until it is returned", async () => {
      const id = await order();
      await pay(id, 10000);
      await cancelMyOrder(userId, id, { confirm: true });
      expect(await row(id)).toMatchObject({ stateKey: "cancelled", paymentStatus: "PAID" });
      const due = await prisma.orderEvent.findFirst({ where: { orderId: id, type: "refund_due" } });
      expect(due?.metadata).toEqual({ amountMinor: 10000 });

      const res = await giveBack(id, 10000);
      ok(res, 201);
      expect(res.json()).toMatchObject({ paidCents: 0, status: "REFUNDED" });
      expect(await row(id)).toMatchObject({
        stateKey: "cancelled",
        paymentStatus: "REFUNDED",
        refundedCents: 10000,
      });
      expect(await reconcilePaidCents()).toEqual([]);
    });

    it("a paid order becomes refunded when the last of it is given back", async () => {
      const id = await order();
      await pay(id, 10000);
      const early = await send("POST", `${id}/refund`);
      expect(refusal(early)).toEqual([422, "order.refund_return_by_hand_first"]);
      expect(early.json().error.message).toContain("(€100.00)");
      ok(await giveBack(id, 4000), 201);
      expect(await row(id)).toMatchObject({ stateKey: "paid", paymentStatus: "PAID" });
      const over = await giveBack(id, 6001);
      expect(refusal(over)).toEqual([422, "order_payment.return_exceeds_held"]);
      expect(over.json().error.message).toContain("No more than €60.00 was");
      ok(await giveBack(id, 6000), 201);
      expect(await row(id)).toMatchObject({
        stateKey: "refunded",
        paymentStatus: "REFUNDED",
        refundedCents: 10000,
      });
      const attempts = await prisma.orderRefundAttempt.findMany({ where: { orderId: id } });
      expect(attempts.map((a) => [a.outcome, a.amountMinor]).sort()).toEqual([
        ["SUCCEEDED", 4000],
        ["SUCCEEDED", 6000],
      ]);
      expect(sentBack()).toEqual([]);
    });

    it("a deposit given back leaves the order unpaid, and it can be cancelled", async () => {
      const id = await order();
      await pay(id, 4000);
      expect(refusal(await cancel(id, "No answer."))).toEqual([422, "order.cancel_deposit_held"]);
      ok(await giveBack(id, 4000), 201);
      expect(await row(id)).toMatchObject({
        paymentStatus: "PENDING",
        paidCents: 0,
        refundedCents: 0,
      });
      ok(await cancel(id, "No answer."));
    });

    it("beside a card, the card is asked for its own part only", async () => {
      const id = await order();
      await pay(id, 4000);
      await prisma.order.update({ where: { id }, data: CARD });
      ok(await cancel(id, "Out of stock."));
      expect(sentBack()).toHaveLength(1);
      expect(sentBack()[0]).toContain("6000");
      expect(await row(id)).toMatchObject({ paymentStatus: "PAID", refundedCents: 6000 });
      ok(await giveBack(id, 4000), 201);
      expect(await row(id)).toMatchObject({ paymentStatus: "REFUNDED", refundedCents: 10000 });
    });

    it("a refund made at the gateway counts beside one made by hand", async () => {
      const id = await order();
      await pay(id, 4000);
      await prisma.order.update({ where: { id }, data: CARD });
      const notice = {
        kind: "refunded",
        providerRef: "pi_1",
        amountMinor: 6000,
      } as Parameters<typeof takeForAnOrder>[0];
      await takeForAnOrder(notice);
      // The cash is still here, so the order is not refunded yet.
      expect(await row(id)).toMatchObject({ stateKey: "paid", refundedCents: 6000 });
      ok(await giveBack(id, 4000), 201);
      expect(await row(id)).toMatchObject({ stateKey: "refunded", refundedCents: 10000 });
    });

    it("a confirmed transfer is not refunded by a provider that moves nothing", async () => {
      const id = await order({
        ...CARD,
        paymentIntentId: "offline:1",
        paymentProviderKey: "offline",
      });
      await prisma.paymentTransaction.create({
        data: {
          providerKey: "offline",
          providerRef: "offline:1",
          amountMinor: 10000,
          currencyCode: "EUR",
          status: "CONFIRMED",
          relatedType: "order",
          relatedId: id,
        },
      });
      ok(await cancel(id, "Out of stock."));
      expect(await row(id)).toMatchObject({ paymentStatus: "PAID", refundedCents: 0 });
      ok(await giveBack(id, 10000), 201);
      expect((await row(id)).paymentStatus).toBe("REFUNDED");
    });

    it("two presses with one key return it once, and two at once never return more than is held", async () => {
      const id = await order();
      await pay(id, 10000);
      const key = { idempotencyKey: "one-press" };
      const twice = await Promise.all([giveBack(id, 3000, key), giveBack(id, 3000, key)]);
      expect(twice.map((res) => res.statusCode)).toEqual([201, 201]);
      const race = await Promise.all([giveBack(id, 7000), giveBack(id, 7000)]);
      expect(race.map((res) => res.statusCode).sort()).toEqual([201, 422]);
      expect(await row(id)).toMatchObject({ refundedCents: 10000, stateKey: "refunded" });
    });

    it("asks for the money capability, a reason, and an order that is open", async () => {
      const id = await order();
      await pay(id, 10000);
      const desk = (await asAdminWithCapability(app, ["orders:manage"])).cookie;
      const body = { amountCents: 100, method: "cash", reason: "x" };
      expect((await send("POST", `${id}/payments/returns`, body, desk)).statusCode).toBe(403);
      expect(refusal(await giveBack(id, 100, { reason: "  " }))).toEqual([
        422,
        "order_desk.reason_required",
      ]);
      await prisma.order.update({ where: { id }, data: { closedAt: new Date() } });
      expect(refusal(await giveBack(id, 100))).toEqual([409, "order_payment.order_closed"]);
    });
  });

  describe("🔴 #59: store credit goes back once", () => {
    const balance = async () =>
      (await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: userId } })).balanceMinor;
    const claimGaveBack = (id: string, amountMinor: number) =>
      walletApi.credit({
        owner: { userId },
        currencyCode: "EUR",
        amountMinor,
        kind: "order_refund",
        reference: { type: "order", id },
        idempotencyKey: `wallet-refund:claim:${id}`,
      });

    it.each(["cancelled", "refunded"])("an order %s after a claim returns the rest", async (to) => {
      const id = await order({ ...CARD, walletAppliedCents: 5000 });
      await claimGaveBack(id, 3000);
      await transitionOrder(id, to, { kind: "system", reason: "t" }, { confirm: true });
      expect(await balance()).toBe(5000);
    });

    it("counts everything but the caller's own credit", async () => {
      const id = await order({ walletAppliedCents: 5000 });
      await claimGaveBack(id, 3000);
      const left = (key?: string) =>
        prisma.$transaction((tx) => storeCreditLeft(tx, { id, walletAppliedCents: 5000 }, key));
      expect([await left(), await left(`wallet-refund:claim:${id}`)]).toEqual([2000, 5000]);
    });
  });
});
