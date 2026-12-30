import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * The balance of an order that was paid and then edited until it owed (#79),
 * paid by its customer: by a payment link, from their own order, or by a
 * transfer with a receipt. The gateway is a fake behind Stripe's client, so the
 * attempt, the ledger, the settlement and the notices are the real ones.
 */
vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notifications/notify.js")>()),
  notify: vi.fn(() =>
    Promise.resolve({ accepted: 0, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 }),
  ),
}));
interface Intent {
  id: string;
  amountCents: number;
  status: string;
}
const stripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  cancelPaymentIntent: vi.fn(),
  refundPaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test"),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => stripe);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asAdmin, asOperatorIn } = await import("../helpers/actors.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");
const { handleStripeEvent } = await import("../../src/services/payments/stripe-webhook.service.js");
const { refundOrderPayment } = await import("../../src/services/order/refund-claim.js");
const { orderUnpaidScanner } =
  await import("../../src/services/notifications/reminders/scanners.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;
let H: { cookie: string };
const intents = new Map<string, Intent>();
const byKey = new Map<string, Intent>();
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  const settle = await prisma.orderTransition.findFirstOrThrow({
    where: { key: "settle_payment" },
  });
  // Without its invoice: an invoiced order refuses an edit of its amount.
  await prisma.orderTransition.update({
    where: { id: settle.id },
    data: { effectKeys: settle.effectKeys.filter((key) => key !== "effect.issue_invoice") },
  });
  bustWorkflowCache();
  H = { cookie: (await asAdmin(app)).cookie! };
  intents.clear();
  byKey.clear();
  vi.clearAllMocks();
  stripe.createPaymentIntent.mockImplementation(
    (input: { amountCents: number; idempotencyKey?: string }) => {
      const key = input.idempotencyKey ?? randomUUID();
      const intent = byKey.get(key) ?? {
        id: `pi_${randomUUID()}`,
        amountCents: input.amountCents,
        status: "requires_payment_method",
      };
      byKey.set(key, intent);
      intents.set(intent.id, intent);
      return Promise.resolve({ ...intent, clientSecret: `cs_${intent.id}` });
    },
  );
  stripe.retrievePaymentIntent.mockImplementation((id: string) =>
    Promise.resolve({ ...intents.get(id)!, clientSecret: `cs_${id}` }),
  );
  stripe.cancelPaymentIntent.mockImplementation((id: string) => {
    intents.get(id)!.status = "canceled";
    return Promise.resolve();
  });
  stripe.refundPaymentIntent.mockImplementation(() => Promise.resolve(`re_${randomUUID()}`));
});

const GUEST = "a-fixture-cart-token-for-the-guest";
const row = (id: string) =>
  prisma.order.findUniqueOrThrow({ where: { id }, include: { events: true } });
const figures = async (id: string) => {
  const { stateKey, paymentStatus, paidCents, totalCents } = await row(id);
  return { stateKey, paymentStatus, paidCents, totalCents };
};
const intentOf = (secret: string) => secret.replace(/^cs_/, "");
/** What Stripe tells us once the card was charged. */
const charged = async (intentId: string) =>
  handleStripeEvent({
    id: `evt_${randomUUID()}`,
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: intentId,
        amount_received: intents.get(intentId)!.amountCents,
        currency: "eur",
        metadata: {},
      },
    },
  } as Parameters<typeof handleStripeEvent>[0]);
const refundedAtTheGateway = async (intentId: string, amount: number) =>
  handleStripeEvent({
    id: `evt_${randomUUID()}`,
    type: "charge.refunded",
    data: { object: { payment_intent: intentId, amount_refunded: amount, currency: "eur" } },
  } as Parameters<typeof handleStripeEvent>[0]);

// An address of its own for each call: the payer's routes are limited by it.
let calls = 0;
const elsewhere = () => ({ remoteAddress: `10.7.${Math.floor(++calls / 250)}.${calls % 250}` });
const startAsCustomer = (id: string) =>
  app.inject({
    ...elsewhere(),
    method: "POST",
    url: `/checkout/${id}/pay`,
    headers: { cookie: `cart_token=${GUEST}` },
  });
const pay = async (id: string) => {
  const res = await startAsCustomer(id);
  expect(res.statusCode, res.body).toBe(200);
  return intentOf((res.json() as { clientSecret: string }).clientSecret);
};
const add = async (id: string, unitPriceCents: number) => {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const slug = `s-${randomUUID()}`;
  const entry = await prisma.entry.create({
    data: { contentTypeId: type.id, title: slug, slug, status: "PUBLISHED", data: {} },
  });
  const res = await app.inject({
    method: "POST",
    url: `/admin/orders/${id}/lines`,
    headers: H,
    payload: { productEntryId: entry.id, title: "Extra", unitPriceCents, kind: "SERVICE" },
  });
  expect(res.statusCode, res.body).toBe(201);
};
const mint = (id: string, headers: Record<string, string> = H) =>
  app.inject({
    method: "POST",
    url: `/admin/orders/${id}/payment-links`,
    headers,
    payload: {},
  });
const tokenOf = (res: Awaited<ReturnType<typeof mint>>) =>
  (res.json() as { link: { token: string } }).link.token;
const land = (token: string) =>
  app.inject({ method: "POST", url: "/checkout/pay-link", payload: { token }, ...elsewhere() });
const move = (id: string, status: string) =>
  app.inject({
    method: "PATCH",
    url: `/admin/orders/${id}/status`,
    headers: H,
    payload: { status, reason: "Asked by phone" },
  });
const refunds = () =>
  stripe.refundPaymentIntent.mock.calls.map(([ref, amount]) => [ref, amount] as [string, number]);

/** 1,000 paid by card through the checkout, then a line of `extra` added. */
async function owing(extra = 250) {
  const { id } = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    guestTokenHash: hashOpaqueToken(GUEST),
    email: "buyer@example.test",
    subtotalCents: 1000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 1000,
    netCents: 1000,
    vatCents: 0,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ title: "Bag", reference: "R-1", unitPriceCents: 1000, kind: "SERVICE" }],
  });
  const first = await pay(id);
  await charged(first);
  expect(await figures(id)).toMatchObject({ stateKey: "paid", paymentStatus: "PAID" });
  await add(id, extra);
  expect(await figures(id)).toMatchObject({ paymentStatus: "PARTIALLY_PAID", paidCents: 1000 });
  return { id, first };
}

const bankMethod = () =>
  prisma.paymentMethod.create({
    data: { key: "bank", title: "Bank", providerKey: "offline", isOffline: true, enabled: true },
  });
/** A transfer the customer says they made and an operator confirms: how much it was for. */
async function transferred(id: string, meanwhile?: () => Promise<void>): Promise<number> {
  const started = await app.inject({
    ...elsewhere(),
    method: "POST",
    url: `/checkout/${id}/offline-payment`,
    headers: { cookie: `cart_token=${GUEST}` },
    payload: { paymentMethodKey: "bank" },
  });
  expect(started.statusCode, started.body).toBeLessThan(300);
  const { transactionId, amountMinor } = (
    started.json() as { payment: { transactionId: string; amountMinor: number } }
  ).payment;
  const receipt = await app.inject({
    ...elsewhere(),
    method: "POST",
    url: `/checkout/${id}/offline-payment/receipt`,
    headers: { cookie: `cart_token=${GUEST}` },
    payload: { reference: "TR-1" },
  });
  expect(receipt.statusCode, receipt.body).toBeLessThan(300);
  await meanwhile?.();
  const confirmed = await app.inject({
    method: "POST",
    url: `/admin/payments/transactions/${transactionId}/confirm`,
    headers: H,
    payload: {},
  });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  return amountMinor;
}

describe("paying the balance", () => {
  it("🔴 by a link: the difference is charged, the order is paid, and nothing is settled twice", async () => {
    const { id, first } = await owing();
    const before = await row(id);
    const effects = await prisma.orderEffectRun.count({ where: { orderId: id } });
    const link = await mint(id);
    expect(link.statusCode, link.body).toBe(201);
    const landed = await land(tokenOf(link));
    expect(landed.statusCode, landed.body).toBe(200);
    expect(landed.json()).toMatchObject({ amountCents: 250 });
    const balance = intentOf((landed.json() as { clientSecret: string }).clientSecret);
    expect(balance).not.toBe(first);
    expect(intents.get(balance)!.amountCents).toBe(250);

    await charged(balance);
    await charged(balance);
    expect(await figures(id)).toEqual({
      stateKey: "paid",
      paymentStatus: "PAID",
      paidCents: 1250,
      totalCents: 1250,
    });
    const after = await row(id);
    expect(after.paidAt).toEqual(before.paidAt);
    expect(after.paymentIntentId, "it names the charge that paid it").toBe(first);
    expect(after.events.filter((event) => event.type === "payment_balance_settled")).toHaveLength(
      1,
    );
    expect(
      await prisma.orderEffectRun.count({ where: { orderId: id } }),
      "no stock, coupon or email effect ran again",
    ).toBe(effects);
    expect(
      await prisma.paymentTransaction.findMany({
        where: { relatedId: id, status: "CONFIRMED" },
        select: { opsFlag: true },
      }),
    ).toEqual([{ opsFlag: null }, { opsFlag: null }]);
    expect((await startAsCustomer(id)).statusCode, "nothing is owed").toBe(409);
  });

  it("🔴 in a state past payment, and not once it is delivered, closed or a draft", async () => {
    const { id } = await owing();
    const at = (data: object) => prisma.order.update({ where: { id }, data });
    await at({ stateKey: "shipped" });
    expect((await startAsCustomer(id)).statusCode).toBe(200);
    for (const data of [
      { stateKey: "delivered" },
      { stateKey: "draft" },
      { stateKey: "shipped", closedAt: new Date() },
    ]) {
      await at(data);
      expect((await startAsCustomer(id)).statusCode, JSON.stringify(data)).toBe(409);
      expect((await mint(id)).statusCode, JSON.stringify(data)).toBe(409);
    }
  });

  it("🔴 two starts at one moment open one payment, and so does a third", async () => {
    const { id } = await owing();
    const [one, two] = await Promise.all([pay(id), pay(id)]);
    expect(two).toBe(one);
    expect(await pay(id)).toBe(one);
    expect(
      await prisma.paymentTransaction.count({ where: { relatedId: id, status: "PENDING" } }),
    ).toBe(1);
  });

  it("🔴 a start that finds another one not named by its gateway yet joins it", async () => {
    const { id } = await owing();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const create = stripe.createPaymentIntent.getMockImplementation()!;
    stripe.createPaymentIntent.mockImplementationOnce(async (input: unknown) => {
      await gate;
      return create(input as never);
    });
    const slow = pay(id);
    await vi.waitFor(() => expect(stripe.createPaymentIntent).toHaveBeenCalledTimes(2));
    const quick = await pay(id);
    release();
    expect(await slow).toBe(quick);
    expect(
      await prisma.paymentTransaction.count({ where: { relatedId: id, status: "PENDING" } }),
    ).toBe(1);
  });

  it("🔴 edited again after a link was sent: the link is dead, and the old payment is withdrawn", async () => {
    const { id } = await owing();
    const token = tokenOf(await mint(id));
    const old = await pay(id);
    await add(id, 100);
    expect((await land(token)).statusCode).toBe(404);
    const fresh = await pay(id);
    expect(intents.get(old)!.status).toBe("canceled");
    expect(intents.get(fresh)!.amountCents).toBe(350);
    await charged(fresh);
    expect(await figures(id)).toMatchObject({ paymentStatus: "PAID", paidCents: 1350 });
  });

  it("🔴 edited while the payer was at the gateway: what arrived is counted, and it owes the rest", async () => {
    const { id } = await owing();
    const old = await pay(id);
    await add(id, 100);
    await charged(old);
    expect(await figures(id)).toMatchObject({ paymentStatus: "PARTIALLY_PAID", paidCents: 1250 });
    expect((await row(id)).events.map((event) => event.type)).toContain("payment_balance_received");
    const rest = await pay(id);
    expect(intents.get(rest)!.amountCents).toBe(100);
    await charged(rest);
    expect(await figures(id)).toMatchObject({ paymentStatus: "PAID", paidCents: 1350 });
    await refundOrderPayment(id);
    expect(refunds().map(([, amount]) => amount)).toEqual([100, 250, 1000]);
  });

  it("🔴 paid in cash first: the card's balance is the charge the order names, and goes back to it", async () => {
    const { id } = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      guestTokenHash: hashOpaqueToken(GUEST),
      email: "buyer@example.test",
      subtotalCents: 1000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ title: "Bag", reference: "R-1", unitPriceCents: 1000, kind: "SERVICE" }],
    });
    const cash = await app.inject({
      method: "POST",
      url: `/admin/orders/${id}/payments`,
      headers: { ...H, "idempotency-key": randomUUID() },
      payload: { amountCents: 1000, method: "cash" },
    });
    expect(cash.statusCode, cash.body).toBe(201);
    await add(id, 250);
    const balance = await pay(id);
    await charged(balance);
    expect(await row(id)).toMatchObject({ paymentStatus: "PAID", paymentIntentId: balance });
    await refundOrderPayment(id);
    expect(refunds(), "the cash is a person's to return").toEqual([[balance, 250]]);
  });

  it("🔴 by a transfer with a receipt, the first one by the same way included", async () => {
    await bankMethod();
    const { id } = await owing();
    const transfer = async (expected: number) => expect(await transferred(id)).toBe(expected);
    await transfer(250);
    expect(await figures(id)).toMatchObject({ paymentStatus: "PAID", paidCents: 1250 });
    await add(id, 40);
    await transfer(40);
    expect(await figures(id)).toMatchObject({ paymentStatus: "PAID", paidCents: 1290 });
  });

  it("🔴 after a part refund and an edit down then up, the desk, a link, a transfer and the customer ask the same", async () => {
    await prisma.paymentMethod.create({
      data: { key: "bank", title: "Bank", providerKey: "offline", isOffline: true, enabled: true },
    });
    const record = (id: string, amountCents: number) =>
      app.inject({
        method: "POST",
        url: `/admin/orders/${id}/payments`,
        headers: { ...H, "idempotency-key": randomUUID() },
        payload: { amountCents, method: "cash" },
      });
    const { id } = await owing(100);
    await charged(await pay(id)); // 1,100 at the gateway, for 1,100
    await refundOrderPayment(id, 200, { key: "refund:claim:part" });
    const extra = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: id, title: "Extra" },
    });
    const removed = await app.inject({
      method: "DELETE",
      url: `/admin/orders/${id}/lines/${extra.id}`,
      headers: H,
    });
    expect(removed.statusCode, removed.body).toBe(200);
    await add(id, 150);
    // It costs 1,150 and is square at 1,000: 900 is held, 100 more was a favour.
    const owed = 150;
    expect((await row(id)).totalCents).toBe(1150);
    expect((await mint(id)).json()).toMatchObject({ link: { amountCents: owed } });
    expect(intents.get(await pay(id))!.amountCents).toBe(owed);
    const transfer = await app.inject({
      ...elsewhere(),
      method: "POST",
      url: `/checkout/${id}/offline-payment`,
      headers: { cookie: `cart_token=${GUEST}` },
      payload: { paymentMethodKey: "bank" },
    });
    expect(transfer.json()).toMatchObject({ payment: { amountMinor: owed } });
    expect((await record(id, owed + 1)).json().error).toMatchObject({
      key: "order_desk.payment_exceeds_owed",
    });
    const paid = await record(id, owed);
    expect(paid.statusCode, paid.body).toBe(201);
    expect(await figures(id)).toMatchObject({ paymentStatus: "PAID", paidCents: 1150 });
  });

  it("🔒 another organisation's operator mints no link for it", async () => {
    const { id } = await owing();
    const org = (name: string) =>
      prisma.organization.create({ data: { key: `o-${randomUUID()}`, name } });
    const [ours, theirs] = [await org("Our shop"), await org("Another shop")];
    const operator = await asOperatorIn(app, ours, ["order_desk:manage"]);
    await prisma.order.update({ where: { id }, data: { organizationId: theirs.id } });
    expect((await mint(id, operator.headers)).statusCode).toBe(404);
    expect(await prisma.paymentLink.count()).toBe(0);
    await prisma.order.update({ where: { id }, data: { organizationId: ours.id } });
    expect((await mint(id, operator.headers)).statusCode, "its own, the control").toBe(201);
  });
});

describe("a balance attempt that comes to nothing", () => {
  it("🔴 abandoned or declined: the order is as it was, and the first charge is still refunded whole", async () => {
    const { id, first } = await owing();
    const balance = await pay(id);
    const before = await figures(id);
    await handleStripeEvent({
      id: "evt_declined",
      type: "payment_intent.payment_failed",
      data: { object: { id: balance, last_payment_error: { code: "card_declined" } } },
    } as Parameters<typeof handleStripeEvent>[0]);
    await handleStripeEvent({
      id: "evt_cancelled",
      type: "payment_intent.canceled",
      data: { object: { id: balance } },
    } as Parameters<typeof handleStripeEvent>[0]);
    expect(await figures(id)).toEqual(before);
    expect(await row(id)).toMatchObject({ paymentIntentId: first, paymentProviderKey: "stripe" });
    await refundOrderPayment(id);
    expect(refunds()).toEqual([[first, 1000]]);
  });

  it("🔴 the unpaid-order reminder and the move that expires an unpaid order pass over it", async () => {
    const { id } = await owing();
    await prisma.order.update({
      where: { id },
      data: { stateKey: "pending_payment", createdAt: new Date(Date.now() - 7 * 86_400_000) },
    });
    const found = await orderUnpaidScanner.scan({
      reminderKey: "order_unpaid",
      now: new Date(),
      offsetMinutes: 60,
      limit: 50,
    });
    expect(found).toEqual([]);
    const { transitionOrder } =
      await import("../../src/services/order/workflow/transition.service.js");
    await expect(
      transitionOrder(id, "cancelled", { kind: "system", reason: "sweep" }, { confirm: true }),
    ).rejects.toMatchObject({ messageKey: "order.cancel_deposit_held" });
  });

  it("🔴 cancelled while it is open: it is withdrawn, the first charge goes back, and a late payment revives nothing", async () => {
    const { id, first } = await owing();
    const balance = await pay(id);
    const res = await move(id, "cancelled");
    expect(res.statusCode, res.body).toBe(200);
    expect(intents.get(balance)!.status).toBe("canceled");
    expect(refunds()).toEqual([[first, 1000]]);
    await charged(balance);
    expect(await row(id)).toMatchObject({ stateKey: "cancelled", paymentStatus: "REFUNDED" });
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { providerRef: balance } }),
    ).toMatchObject({ status: "CONFIRMED", opsFlag: "payments.not_applied" });
  });

  it("🔴 delivered while it is open: counted; closed since: nothing moves, and an operator is told", async () => {
    for (const [closedAt, status, opsFlag] of [
      [null, "PAID", null],
      [new Date(), "PARTIALLY_PAID", "payments.not_applied"],
    ] as const) {
      const { id } = await owing();
      const balance = await pay(id);
      await prisma.order.update({ where: { id }, data: { stateKey: "delivered", closedAt } });
      await charged(balance);
      expect(await figures(id)).toMatchObject({ stateKey: "delivered", paymentStatus: status });
      expect(
        await prisma.paymentTransaction.findUniqueOrThrow({ where: { providerRef: balance } }),
      ).toMatchObject({ status: "CONFIRMED", opsFlag });
    }
  });

  it("🔴 paid between the refund and the cancellation's own write: refused, and asked again both are back", async () => {
    const { id, first } = await owing();
    const balance = await pay(id);
    stripe.cancelPaymentIntent.mockRejectedValue(new Error("the payment is being taken"));
    stripe.refundPaymentIntent.mockImplementationOnce(async () => {
      await charged(balance);
      return "re_first";
    });
    expect((await move(id, "cancelled")).statusCode).toBe(409);
    expect(await figures(id)).toMatchObject({ stateKey: "paid", paymentStatus: "PAID" });
    expect((await move(id, "cancelled")).statusCode).toBe(200);
    expect(refunds()).toEqual([
      [first, 1000],
      [balance, 250],
    ]);
    expect(await row(id)).toMatchObject({ paymentStatus: "REFUNDED", refundedCents: 1250 });
  });
});

it("🔴 cancelled once both are paid: both go back; a notice of each afterwards adds nothing", async () => {
  const { id, first } = await owing();
  const balance = await pay(id);
  await charged(balance);
  expect((await move(id, "cancelled")).statusCode).toBe(200);
  expect(refunds()).toEqual([
    [balance, 250],
    [first, 1000],
  ]);
  await refundedAtTheGateway(balance, 250);
  await refundedAtTheGateway(first, 1000);
  expect(await row(id)).toMatchObject({ paymentStatus: "REFUNDED", refundedCents: 1250 });
});

it("🔴 a notice of a refund made at the gateway, for each charge", async () => {
  const { id, first } = await owing();
  const balance = await pay(id);
  await charged(balance);
  await refundedAtTheGateway(balance, 250);
  expect(await row(id)).toMatchObject({ paymentStatus: "PAID", refundedCents: 250 });
  await refundedAtTheGateway(first, 1000);
  expect(await row(id)).toMatchObject({ paymentStatus: "REFUNDED", refundedCents: 1250 });
});

/** Unpaid, 1,000 in two lines. */
async function opened() {
  const { id } = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    guestTokenHash: hashOpaqueToken(GUEST),
    email: "buyer@example.test",
    subtotalCents: 1000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 1000,
    netCents: 1000,
    vatCents: 0,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [
      { title: "Bag", reference: "R-1", unitPriceCents: 800, kind: "SERVICE" },
      { title: "Strap", reference: "R-2", unitPriceCents: 200, kind: "SERVICE" },
    ],
  });
  return id;
}
const lower = async (id: string) => {
  const strap = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id, title: "Strap" } });
  const res = await app.inject({
    method: "DELETE",
    url: `/admin/orders/${id}/lines/${strap.id}`,
    headers: H,
  });
  expect(res.statusCode, res.body).toBe(200);
};
const page = async (id: string) =>
  (await app.inject({ method: "GET", url: `/admin/orders/${id}`, headers: H })).json().order;

it("🔴 a transfer whose receipt is confirmed: a person gives the difference back", async () => {
  const id = await opened();
  await bankMethod();
  await transferred(id, () => lower(id));
  expect(await figures(id)).toMatchObject({ paymentStatus: "PAID", paidCents: 1000 });
  expect(await page(id)).toMatchObject({
    settlement: { owedCents: 0, refundableCents: 200, gatewayRefundableCents: 0 },
    moneyByHand: { heldCents: 1000, dueCents: 200 },
  });
});
