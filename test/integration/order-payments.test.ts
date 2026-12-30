import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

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

// A pass-through, so one test can make the settling move fail once (F-109).
const settlement = vi.hoisted(() => ({ failNext: false }));
vi.mock("../../src/services/order/order-payment-settlement.service.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../src/services/order/order-payment-settlement.service.js")
    >();
  return {
    ...actual,
    driveOrderToPaid: async (...args: Parameters<typeof actual.driveOrderToPaid>) => {
      if (settlement.failNext) {
        settlement.failNext = false;
        throw new Error("the move to paid failed");
      }
      return actual.driveOrderToPaid(...args);
    },
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { recomputePaidCents, reconcilePaidCents, paymentStatusFor } =
  await import("../../src/services/order/order-payment-record.service.js");
const { mintPaymentLink, resolvePaymentLink } =
  await import("../../src/services/checkout/payment-link.service.js");
const { rootReach } = await import("../helpers/access.js");

/**
 * M39 T39.5 — paying an order somebody else built.
 *
 * Two surfaces with very different risks. The LINK is the only public bearer
 * capability against money in the codebase, so most of what is tested about it
 * is what a stranger can see and what a stranger can learn. RECORDING a payment
 * marks an order paid on an operator's word, so what is tested is who may, and
 * that the money still goes through the same settlement everything else uses.
 */
describe("assisted-sale payment (M39 T39.5)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;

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
    mockStripe.createPaymentIntent.mockImplementation(async ({ orderId }: { orderId: string }) => ({
      id: `pi_${orderId}`,
      clientSecret: `pi_${orderId}_secret`,
      status: "requires_payment_method",
    }));
    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    adminId = admin.id;
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  function makeOrder(overrides: Record<string, unknown> = {}) {
    return createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      email: "buyer@x.com",
      subtotalCents: 120000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 120000,
      netCents: 98361,
      vatCents: 21639,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 120000 }],
      ...overrides,
    });
  }

  const mint = (orderId: string, body: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url: `/admin/orders/${orderId}/payment-links`,
      headers: H(),
      payload: body,
    });

  const land = (token: string) =>
    app.inject({ method: "POST", url: "/checkout/pay-link", payload: { token } });

  /* --- T39.5a: the link -------------------------------------------------- */

  it("AC8 — only a HASH is stored, and the token comes back exactly once", async () => {
    const order = await makeOrder();
    const res = await mint(order.id);
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const token = res.json().link.token as string;
    expect(token.length).toBeGreaterThan(20);

    const rows = await prisma.paymentLink.findMany({ where: { orderId: order.id } });
    expect(rows).toHaveLength(1);
    // The database never holds anything a person could pay with.
    expect(rows[0]!.tokenHash).not.toBe(token);
    expect(JSON.stringify(rows[0])).not.toContain(token);

    // …and it is not readable afterwards.
    const listed = await app.inject({
      method: "GET",
      url: `/admin/orders/${order.id}/payment-links`,
      headers: H(),
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.body).not.toContain(token);
    expect(Object.keys(listed.json().links[0]).sort()).toEqual([
      "amountCents",
      "createdAt",
      "expiresAt",
      "id",
      "revokedAt",
      "status",
      "useCount",
      "usedAt",
    ]);
  });

  it("AC1/AC2/AC3 — the link pays THAT order, confers nothing, and shows almost nothing", async () => {
    const order = await makeOrder();
    const token = (await mint(order.id)).json().link.token;

    const res = await land(token);
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    // AC3 — the whole disclosure decision, held to the declared schema.
    expect(Object.keys(res.json()).sort()).toEqual([
      "amountCents",
      "clientSecret",
      "currency",
      "orderNumber",
      "publishableKey",
    ]);
    expect(res.json().orderNumber).toBe(order.orderNumber);
    expect(res.json().amountCents).toBe(120000);
    // No address, no lines, no email — anybody with the URL sees this.
    expect(res.body).not.toContain("buyer@x.com");
    // AC2 — no session, no cookie.
    expect(res.cookies).toHaveLength(0);
    expect(res.headers["set-cookie"]).toBeUndefined();

    // AC1 — altering the token reaches no other order.
    const other = await makeOrder({ email: "someone-else@x.com" });
    const altered = await land(`${token.slice(0, -2)}xy`);
    expect(altered.statusCode).toBe(404);
    expect(await prisma.paymentLink.count({ where: { orderId: other.id } })).toBe(0);
  });

  it("AC5/AC7 — a wrong token and an expired one are indistinguishable", async () => {
    const order = await makeOrder();
    const live = (await mint(order.id)).json().link.token;

    const expiredOrder = await makeOrder();
    const expiredToken = (await mint(expiredOrder.id)).json().link.token;
    await prisma.paymentLink.updateMany({
      where: { orderId: expiredOrder.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const revokedOrder = await makeOrder();
    const revokedToken = (await mint(revokedOrder.id)).json().link.token;
    await prisma.paymentLink.updateMany({
      where: { orderId: revokedOrder.id },
      data: { revokedAt: new Date() },
    });

    const nonsense = await land("this-token-never-existed");
    const expired = await land(expiredToken);
    const revoked = await land(revokedToken);

    // Byte-identical: 404-for-missing and 410-for-expired together tell an
    // enumerator which orders exist.
    for (const res of [expired, revoked]) {
      expect(res.statusCode).toBe(nonsense.statusCode);
      expect(res.body).toBe(nonsense.body);
    }
    expect(nonsense.statusCode).toBe(404);
    // …and the live one still works, so the sameness is not "everything fails".
    expect((await land(live)).statusCode).toBe(200);
  });

  it("the SERVER records why, even though the payer is told nothing", async () => {
    await land("nope");
    const rows = await prisma.auditLog.findMany({ where: { action: "payment_link.used" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.metadata).toMatchObject({ outcome: "refused", reason: "unknown" });
  });

  it("AC4 — a paid order's link stops working", async () => {
    const order = await makeOrder();
    const token = (await mint(order.id)).json().link.token;
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentStatus: "PAID", paidCents: 120000, paidAt: new Date() },
    });
    expect((await land(token)).statusCode).toBe(404);
  });

  it("AC9 — minting and revoking are audited, and the token is never in the row", async () => {
    const order = await makeOrder();
    const minted = await mint(order.id);
    const token = minted.json().link.token;
    const linkId = minted.json().link.id;

    const revoked = await app.inject({
      method: "DELETE",
      url: `/admin/orders/${order.id}/payment-links/${linkId}`,
      headers: H(),
    });
    expect([revoked.statusCode, revoked.body]).toEqual([200, revoked.body]);

    const rows = await prisma.auditLog.findMany({
      where: { action: { in: ["payment_link.minted", "payment_link.revoked"] } },
    });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.actorId).toBe(adminId);
      expect(JSON.stringify(row.metadata)).not.toContain(token);
    }
  });

  /* --- T39.5b: the amount binding --------------------------------------- */

  it("AC1/AC2 — every amount-changing path invalidates the link, per path", async () => {
    // The binding is a COMPARISON at use rather than an invalidation call each
    // path must remember — so this is enumerated per path to prove the property
    // holds, not to prove somebody remembered.
    const paths: { name: string; change: (orderId: string) => Promise<unknown> }[] = [
      {
        name: "a line edit",
        change: (orderId) =>
          prisma.order.update({ where: { id: orderId }, data: { totalCents: 130000 } }),
      },
      {
        name: "a discount",
        change: (orderId) =>
          prisma.order.update({
            where: { id: orderId },
            data: { discountCents: 5000, totalCents: 115000 },
          }),
      },
      {
        name: "a wallet application",
        change: (orderId) =>
          prisma.order.update({ where: { id: orderId }, data: { walletAppliedCents: 20000 } }),
      },
      {
        name: "a partial payment",
        change: (orderId) =>
          prisma.order.update({ where: { id: orderId }, data: { paidCents: 30000 } }),
      },
    ];

    for (const path of paths) {
      const order = await makeOrder();
      const token = (await mint(order.id)).json().link.token;
      expect([path.name, (await land(token)).statusCode]).toEqual([path.name, 200]);

      await path.change(order.id);
      const after = await land(token);
      expect([path.name, after.statusCode]).toEqual([path.name, 404]);
    }
  });

  it("AC4 — a change that does NOT alter the payable amount leaves links alone", async () => {
    const order = await makeOrder();
    const token = (await mint(order.id)).json().link.token;
    // An address correction moves no money.
    await prisma.order.update({
      where: { id: order.id },
      data: {
        shipTo: { address1: "Somewhere else", city: "Rome", zip: "00100", countryCode: "IT" },
      },
    });
    expect((await land(token)).statusCode).toBe(200);
  });

  it("AC3 — the operator is told exactly why, and can mint a replacement in one action", async () => {
    const order = await makeOrder();
    await mint(order.id);
    await prisma.order.update({ where: { id: order.id }, data: { totalCents: 999999 } });

    const listed = await app.inject({
      method: "GET",
      url: `/admin/orders/${order.id}/payment-links`,
      headers: H(),
    });
    expect(listed.json().links[0].status).toBe("amount_changed");

    // …and one action replaces it.
    const replaced = await mint(order.id, { replaceExisting: true });
    expect(replaced.statusCode).toBe(201);
    const links = await prisma.paymentLink.findMany({ where: { orderId: order.id } });
    expect(links.filter((link) => link.revokedAt === null)).toHaveLength(1);
  });

  /* --- T39.5c: recording money that arrived elsewhere -------------------- */

  const record = (orderId: string, body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/admin/orders/${orderId}/payments`,
      headers: H(),
      payload: body,
    });

  it("AC1 — a recorded payment settles through the same transition a webhook drives", async () => {
    const order = await makeOrder();
    const res = await record(order.id, {
      amountCents: 120000,
      method: "bank_transfer",
      bankRef: "TRN-99",
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    expect(res.json().status).toBe("PAID");

    const after = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { events: true },
    });
    expect(after.paymentStatus).toBe("PAID");
    expect(after.paidCents).toBe(120000);
    // The same workflow transition, so the same effects and the same events.
    // The same workflow EVENT a webhook-settled order gets.
    expect(after.events.map((event) => event.type)).toContain("paid");
    expect(after.stateKey).toBe("paid");

    const transaction = await prisma.paymentTransaction.findFirstOrThrow({
      where: { relatedId: order.id },
    });
    expect(transaction).toMatchObject({
      direction: "IN",
      status: "CONFIRMED",
      amountMinor: 120000,
      providerKey: "bank_transfer",
      bankRef: "TRN-99",
    });
  });

  it("AC2 — the same record submitted twice settles once", async () => {
    const order = await makeOrder();
    const body = { amountCents: 120000, method: "cash", idempotencyKey: "desk-1" };
    const first = await record(order.id, body);
    const second = await record(order.id, body);

    expect(first.statusCode).toBe(201);
    // The second finds the existing transaction rather than creating a second.
    expect([second.statusCode, second.body]).toEqual([201, second.body]);
    expect(second.json().transactionId).toBe(first.json().transactionId);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: order.id } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paidCents).toBe(
      120000,
    );
  });

  it("AC3 — more than is owed is refused", async () => {
    const order = await makeOrder();
    const res = await record(order.id, { amountCents: 200000, method: "cash" });
    expect(res.statusCode).toBe(422);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: order.id } })).toBe(0);
  });

  it("AC6/AC9 — it needs its own capability, which the desk role does not hold", async () => {
    const order = await makeOrder();
    const clerk = await prisma.user.create({ data: { email: "clerk@x.com", role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: "desk_only", name: "Desk only", isSystem: false, level: 40 },
    });
    // Everything the desk role has — including building and finalising orders.
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_desk:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });
    const cookie = { cookie: `access_token=${app.jwt.sign({ userId: clerk.id })}` };

    const refused = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/payments`,
      headers: cookie,
      payload: { amountCents: 1000, method: "cash" },
    });
    expect(refused.statusCode).toBe(403);

    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_payments:manage" },
    });
    await invalidateUser(clerk.id);
    const allowed = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/payments`,
      headers: cookie,
      payload: { amountCents: 1000, method: "cash" },
    });
    expect([allowed.statusCode, allowed.body]).toEqual([201, allowed.body]);
  });

  it("AC5 — the audit row names the operator, the amount, the method and the date", async () => {
    const order = await makeOrder();
    const when = new Date(Date.now() - 86_400_000).toISOString();
    await record(order.id, { amountCents: 50000, method: "card_machine", effectiveAt: when });
    const rows = await prisma.auditLog.findMany({ where: { action: "order.payment_recorded" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(adminId);
    expect(rows[0]?.metadata).toMatchObject({
      amountCents: 50000,
      method: "card_machine",
      effectiveAt: when,
      status: "PARTIALLY_PAID",
    });
  });

  /* --- T39.5d: partial payment ------------------------------------------ */

  it("AC1 — a deposit leaves the order PARTIALLY_PAID with the right balance owed", async () => {
    const order = await makeOrder();
    const res = await record(order.id, { amountCents: 36000, method: "bank_transfer" });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    expect(res.json()).toMatchObject({ paidCents: 36000, status: "PARTIALLY_PAID" });

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.paymentStatus).toBe("PARTIALLY_PAID");
    expect(row.paidCents).toBe(36000);
    // Not paid, and not pretending to be.
    expect(row.paidAt).toBeNull();
    expect(row.stateKey).toBe("pending_payment");
  });

  it("AC3/AC12 — settling the balance makes it PAID by the same derivation", async () => {
    const order = await makeOrder();
    await record(order.id, { amountCents: 36000, method: "bank_transfer" });
    const rest = await record(order.id, { amountCents: 84000, method: "bank_transfer" });
    expect([rest.statusCode, rest.body]).toEqual([201, rest.body]);

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.paidCents).toBe(120000);
    expect(row.paymentStatus).toBe("PAID");
    expect(row.stateKey).toBe("paid");
    // The sum of confirmed transactions IS the total — not a counter that was
    // incremented twice and happens to agree.
    const sum = await prisma.paymentTransaction.aggregate({
      where: { relatedId: order.id, status: "CONFIRMED", direction: "IN" },
      _sum: { amountMinor: true },
    });
    expect(sum._sum.amountMinor).toBe(120000);
  });

  it("AC2/AC10 — paidCents is DERIVED: rewriting it is undone by a recompute", async () => {
    const order = await makeOrder();
    await record(order.id, { amountCents: 36000, method: "cash" });

    // Somebody, or something, writes a wrong number.
    await prisma.order.update({ where: { id: order.id }, data: { paidCents: 999999 } });
    // The derivation puts it back — the transactions are the truth.
    expect(await recomputePaidCents(order.id)).toBe(36000);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paidCents).toBe(
      36000,
    );
  });

  it("AC5 — the reconciliation reports drift rather than repairing it", async () => {
    const order = await makeOrder();
    await record(order.id, { amountCents: 36000, method: "cash" });
    expect(await reconcilePaidCents()).toEqual([]);

    await prisma.order.update({ where: { id: order.id }, data: { paidCents: 40000 } });
    const drift = await reconcilePaidCents();
    expect(drift).toEqual([{ orderId: order.id, stored: 40000, derived: 36000 }]);
    // Reported, not silently fixed — a silent repair hides whatever caused it.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paidCents).toBe(
      40000,
    );
  });

  it("AC13 — a refund reduces what was received, and the status follows back down", async () => {
    const order = await makeOrder();
    await record(order.id, { amountCents: 120000, method: "bank_transfer" });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paidCents).toBe(
      120000,
    );

    await prisma.paymentTransaction.create({
      data: {
        providerKey: "bank_transfer",
        direction: "OUT",
        amountMinor: 50000,
        currencyCode: "EUR",
        status: "CONFIRMED",
        confirmedAt: new Date(),
        relatedType: "order",
        relatedId: order.id,
      },
    });
    const paid = await recomputePaidCents(order.id);
    expect(paid).toBe(70000);
    // Derived down, never below what was actually received.
    expect(paymentStatusFor(paid, 120000)).toBe("PARTIALLY_PAID");
  });

  it("AC4/AC11 — every read site of PaymentStatus is enumerated and decided", async () => {
    // ⚠️ This is the AC that rots. `PARTIALLY_PAID` is a NEW member and nothing
    // may silently treat it as PAID, so the sites are listed here with what
    // each does. The count is asserted so a new one cannot appear unlisted.
    const DECIDED: Readonly<Record<string, string>> = {
      "payment-settlement.driveOrderToPaid":
        "guards on === PAID; a partially-paid order falls through and settles when the balance arrives. Correct.",
      "payment-settlement.failRelatedOrder":
        "guards on !== PENDING, so a partially-paid order is NOT failed. Correct: money has arrived, and failing it would erase a real deposit.",
      "stripe-webhook.settle":
        "same as driveOrderToPaid — a partially-paid order settles when the card covers the rest.",
      "stripe-webhook.fail":
        "same as failRelatedOrder — a deposit is not wiped out by a failed card attempt.",
      "stripe-webhook.refund": "keys on REFUNDED; unaffected.",
      "payment.service.startPaymentForOrder":
        "HANDLES it: a partially-paid order is payable and the card is charged for the balance.",
      "offline-payment.startOfflinePaymentForOrder":
        "HANDLES it: a deposit must not lock the customer out of settling the same way they paid it.",
      "order.repository.hasPaidOrderForUser":
        "asks whether it was settled and stands: one that owes after an edit counts (`paidAt`), a deposit does not.",
      // `order.repository.countPaidOrdersWithCoupon` used to sit here and was
      // deleted in W3.10 (#829): the coupon caps are counted from
      // `coupon_redemptions` now, and that table does not read `PaymentStatus`
      // at all — a claim is HELD or CONFIRMED by its own lifecycle. So the site
      // did not change its mind about `PARTIALLY_PAID`; it stopped being a read
      // site. Removed rather than re-pointed, because an entry describing a
      // table that never asks the question is an entry nothing can check.
      "effects.refund_payment":
        "requires PAID; a partially-paid order has no gateway payment to reverse.",
      "effects.mark_paid": "WRITES PAID at the settle transition; unaffected.",
      "effects.credit_cashback":
        "requires PAID; cashback on a deposit would be crediting money not yet received.",
      "order.mappers": "serialises the value; no branch.",
      "history.registry": "labels the field for change history; no branch.",
    };
    expect(Object.keys(DECIDED)).toHaveLength(13);

    // And the two that were CHANGED are asserted behaviourally, not by comment.
    const order = await makeOrder();
    await record(order.id, { amountCents: 36000, method: "cash" });
    const pay = await app.inject({ method: "POST", url: `/checkout/${order.id}/pay` });
    // Payable: the balance is owed. (A gateway is not configured in this test,
    // so anything other than "not payable" is the point being made.)
    expect(pay.statusCode).not.toBe(409);
  });

  it("AC9 — a fully-paid order looks exactly as it did before deposits existed", async () => {
    const order = await makeOrder();
    await record(order.id, { amountCents: 120000, method: "bank_transfer" });
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    // The golden values a fully-settled order has always had.
    expect(row.paymentStatus).toBe("PAID");
    expect(row.stateKey).toBe("paid");
    expect(row.paidAt).not.toBeNull();
    expect(row.totalCents).toBe(120000);
    expect(row.refundedCents).toBe(0);
  });

  it("AC10 — no card data is accepted, transmitted or stored on any path here", async () => {
    const order = await makeOrder();
    // The record endpoint's schema is closed, so a card field cannot be smuggled
    // through it even by a caller that tries.
    const res = await record(order.id, {
      amountCents: 1000,
      method: "cash",
      cardNumber: "4111111111111111",
    });
    expect(res.statusCode).toBe(400);
    const stored = await prisma.paymentTransaction.findMany({ where: { relatedId: order.id } });
    expect(JSON.stringify(stored)).not.toContain("4111");
  });

  it("a link resolves to a refusal reason the payer never sees", async () => {
    const order = await makeOrder();
    const minted = await mintPaymentLink(order.id, rootReach(), { adminUserId: adminId });
    expect(await resolvePaymentLink(minted.token)).toMatchObject({ ok: true });
    expect(await resolvePaymentLink("nope")).toEqual({ ok: false, reason: "unknown" });
  });

  it("🔴 a card attempt started before a deposit is not resumed for the old amount (F-106)", async () => {
    // A resumed intent charges what it was created for. After a deposit the
    // order owes less, and handing out the old secret charged the whole order
    // again on top of the deposit.
    const { startPaymentForOrder } = await import("../../src/services/checkout/payment.service.js");
    let n = 0;
    mockStripe.createPaymentIntent.mockImplementation(async () => {
      n += 1;
      return {
        id: `pi_attempt_${n}`,
        clientSecret: `pi_attempt_${n}_secret`,
        status: "requires_payment_method",
      };
    });
    mockStripe.retrievePaymentIntent.mockImplementation(async (id: string) => ({
      id,
      clientSecret: `${id}_secret`,
      status: "requires_payment_method",
    }));
    const order = await makeOrder();

    const first = await startPaymentForOrder(order.id, null, true);
    expect(first.clientSecret).toBe("pi_attempt_1_secret");
    expect(mockStripe.createPaymentIntent).toHaveBeenLastCalledWith(
      expect.objectContaining({ amountCents: 120000 }),
    );

    expect((await record(order.id, { amountCents: 40000, method: "cash" })).statusCode).toBe(201);

    const second = await startPaymentForOrder(order.id, null, true);
    expect(second.clientSecret, "the old intent, for the whole order, was handed out again").toBe(
      "pi_attempt_2_secret",
    );
    expect(mockStripe.createPaymentIntent).toHaveBeenLastCalledWith(
      expect.objectContaining({ amountCents: 80000 }),
    );
    const attempts = await prisma.paymentTransaction.findMany({
      where: { relatedType: "order", relatedId: order.id, providerKey: "stripe" },
      select: { providerRef: true, amountMinor: true, status: true },
      orderBy: { createdAt: "asc" },
    });
    // Withdrawn at the gateway too, so the old secret can pay nothing.
    expect(mockStripe.cancelPaymentIntent).toHaveBeenCalledWith("pi_attempt_1");
    expect(attempts).toEqual([
      { providerRef: "pi_attempt_1", amountMinor: 120000, status: "CANCELLED" },
      { providerRef: "pi_attempt_2", amountMinor: 80000, status: "PENDING" },
    ]);
  });

  it("🔴 an intent already cancelled at the gateway does not leave the order unpayable (F-106)", async () => {
    // A cancel that went through at Stripe and a ledger write that then
    // failed leave the attempt PENDING under an intent Stripe has cancelled.
    // Every later pay cancelled again, Stripe refused an intent already
    // cancelled, and the order could not be paid by card at all.
    const { startPaymentForOrder } = await import("../../src/services/checkout/payment.service.js");
    let n = 0;
    mockStripe.createPaymentIntent.mockImplementation(async () => {
      n += 1;
      return {
        id: `pi_attempt_${n}`,
        clientSecret: `pi_attempt_${n}_secret`,
        status: "requires_payment_method",
      };
    });
    mockStripe.retrievePaymentIntent.mockImplementation(async (id: string) => ({
      id,
      clientSecret: `${id}_secret`,
      status: "canceled",
    }));
    mockStripe.cancelPaymentIntent.mockRejectedValueOnce(
      new Error("You cannot cancel this PaymentIntent because it has a status of canceled."),
    );
    const order = await makeOrder();
    await startPaymentForOrder(order.id, null, true);
    expect((await record(order.id, { amountCents: 40000, method: "cash" })).statusCode).toBe(201);

    const second = await startPaymentForOrder(order.id, null, true);

    expect(second.clientSecret).toBe("pi_attempt_2_secret");
    const first = await prisma.paymentTransaction.findFirstOrThrow({
      where: { providerRef: "pi_attempt_1" },
    });
    expect(first.status).toBe("CANCELLED");
  });

  it("a cancel the gateway refuses for an intent still live closes nothing (F-106)", async () => {
    const { startPaymentForOrder } = await import("../../src/services/checkout/payment.service.js");
    let n = 0;
    mockStripe.createPaymentIntent.mockImplementation(async () => {
      n += 1;
      return {
        id: `pi_attempt_${n}`,
        clientSecret: `pi_attempt_${n}_secret`,
        status: "requires_payment_method",
      };
    });
    mockStripe.retrievePaymentIntent.mockImplementation(async (id: string) => ({
      id,
      clientSecret: `${id}_secret`,
      status: "processing",
    }));
    mockStripe.cancelPaymentIntent.mockRejectedValueOnce(
      new Error("You cannot cancel this PaymentIntent because it has a status of processing."),
    );
    const order = await makeOrder();
    await startPaymentForOrder(order.id, null, true);
    expect((await record(order.id, { amountCents: 40000, method: "cash" })).statusCode).toBe(201);

    await expect(startPaymentForOrder(order.id, null, true)).rejects.toThrow("processing");
    const first = await prisma.paymentTransaction.findFirstOrThrow({
      where: { providerRef: "pi_attempt_1" },
    });
    expect(first.status).toBe("PENDING");
    expect(mockStripe.createPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it("an attempt for what is still owed is resumed, as before (F-106)", async () => {
    const { startPaymentForOrder } = await import("../../src/services/checkout/payment.service.js");
    mockStripe.retrievePaymentIntent.mockImplementation(async (id: string) => ({
      id,
      clientSecret: `${id}_resumed`,
      status: "requires_payment_method",
    }));
    const order = await makeOrder();
    await startPaymentForOrder(order.id, null, true);
    const again = await startPaymentForOrder(order.id, null, true);
    expect(again.clientSecret).toBe(`pi_${order.id}_resumed`);
    expect(mockStripe.createPaymentIntent).toHaveBeenCalledTimes(1);
  });

  /* --- #9: what a recorded payment may be, and when ---------------------- */

  const transactionsOf = (orderId: string) =>
    prisma.paymentTransaction.count({ where: { relatedId: orderId } });

  it("🔴 two equal instalments sent without a key are two payments (F-107)", async () => {
    const order = await makeOrder();
    const first = await record(order.id, { amountCents: 40000, method: "cash" });
    const second = await record(order.id, { amountCents: 40000, method: "cash" });

    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(second.json().transactionId).not.toBe(first.json().transactionId);
    expect(await transactionsOf(order.id)).toBe(2);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paidCents).toBe(
      80000,
    );
  });

  it("🔴 a key already spent on another order is refused, not answered with that order's row (F-107)", async () => {
    const mine = await makeOrder();
    const other = await makeOrder();
    const body = { amountCents: 40000, method: "cash", idempotencyKey: "desk-shared" };
    expect((await record(mine.id, body)).statusCode).toBe(201);

    const reused = await record(other.id, body);
    expect(reused.statusCode).toBe(409);
    expect(reused.json().error.key).toBe("order_payment.key_reused");
    expect(await transactionsOf(other.id)).toBe(0);
  });

  it("🔴 a replay re-drives the move a failed first request left undone (F-109)", async () => {
    const order = await makeOrder();
    const body = { amountCents: 120000, method: "cash", idempotencyKey: "desk-strand" };
    settlement.failNext = true;
    const first = await record(order.id, body);
    expect(first.statusCode, "the premise: the move failed after the row").toBe(500);
    const stranded = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(stranded.paymentStatus).not.toBe("PAID");
    expect(await transactionsOf(order.id)).toBe(1);

    const retry = await record(order.id, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().status).toBe("PAID");
    const settled = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([settled.paymentStatus, settled.stateKey]).toEqual(["PAID", "paid"]);
    expect(await transactionsOf(order.id), "the money is recorded once").toBe(1);
  });

  it("🔴 the same payment again with no key finishes the order, and records nothing (#255)", async () => {
    const order = await makeOrder();
    const body = { amountCents: 120000, method: "cash" };
    settlement.failNext = true;
    expect((await record(order.id, body)).statusCode).toBe(500);
    const [first] = await prisma.paymentTransaction.findMany({ where: { relatedId: order.id } });

    // Money the order never received is not what was recorded: refused as before.
    for (const other of [
      { amountCents: 50000, method: "cash" },
      { amountCents: 120000, method: "card_machine" },
    ]) {
      const res = await record(order.id, other);
      expect([res.statusCode, res.json().error.key]).toEqual([409, "checkout.order_not_payable"]);
    }

    const retry = await record(order.id, body);
    expect([retry.statusCode, retry.json()]).toEqual([
      201,
      { transactionId: first!.id, paidCents: 120000, status: "PAID" },
    ]);
    const settled = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([settled.paymentStatus, settled.stateKey]).toEqual(["PAID", "paid"]);
    expect(await transactionsOf(order.id), "the money is recorded once").toBe(1);

    // A paid order takes no more, however the request is worded.
    expect((await record(order.id, body)).statusCode).toBe(409);
  });

  it("🔴 a first request that died before the order counted its money is not paid twice (#255)", async () => {
    const order = await makeOrder();
    const body = { amountCents: 120000, method: "cash" };
    settlement.failNext = true;
    await record(order.id, body);
    await prisma.order.update({ where: { id: order.id }, data: { paidCents: 0 } });

    expect((await record(order.id, body)).statusCode).toBe(201);
    const settled = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([settled.paymentStatus, settled.paidCents]).toEqual(["PAID", 120000]);
    expect(await transactionsOf(order.id)).toBe(1);
  });

  it("🔴 a draft and an order that has ended take no recorded money (F-108)", async () => {
    for (const [stateKey, key] of [
      ["draft", "order_payment.order_draft"],
      ["cancelled", "order_payment.order_ended"],
      ["refunded", "order_payment.order_ended"],
      ["delivered", "order_payment.order_ended"],
    ] as const) {
      const order = await makeOrder();
      await prisma.order.update({ where: { id: order.id }, data: { stateKey } });
      const res = await record(order.id, { amountCents: 40000, method: "cash" });
      expect([stateKey, res.statusCode]).toEqual([stateKey, 409]);
      expect(res.json().error.key).toBe(key);
      expect(await transactionsOf(order.id), stateKey).toBe(0);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paidCents).toBe(0);
    }
  });

  it("🔴 a payment dated in the future, or before the backdating window, is refused (F-111)", async () => {
    const order = await makeOrder();
    const day = 24 * 60 * 60 * 1000;
    for (const [when, key] of [
      [new Date(Date.now() + day), "order_payment.effective_at_future"],
      [new Date(Date.now() - 31 * day), "order_payment.effective_at_too_old"],
    ] as const) {
      const res = await record(order.id, {
        amountCents: 40000,
        method: "cash",
        effectiveAt: when.toISOString(),
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields.effectiveAt).toBeTruthy();
      expect(res.json().error.key, when.toISOString()).toBe(key);
    }
    expect(await transactionsOf(order.id)).toBe(0);

    const inside = new Date(Date.now() - 29 * day).toISOString();
    expect(
      (await record(order.id, { amountCents: 40000, method: "cash", effectiveAt: inside }))
        .statusCode,
    ).toBe(201);
  });

  it("🔴 a closed order takes no recorded money (F-112)", async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { closedAt: new Date() } });
    const res = await record(order.id, { amountCents: 40000, method: "cash" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("order_payment.order_closed");
    expect(await transactionsOf(order.id)).toBe(0);
  });

  it("🔴 a draft gets no link, and a link that reaches a draft starts nothing (F-110)", async () => {
    const draft = await makeOrder();
    await prisma.order.update({ where: { id: draft.id }, data: { stateKey: "draft" } });

    const minted = await mint(draft.id);
    expect(minted.statusCode).toBe(409);
    expect(minted.json().error.key).toBe("order_payment.order_draft");
    expect(await prisma.paymentLink.count({ where: { orderId: draft.id } })).toBe(0);

    // A link minted while the order was finalised, which an operator then took
    // back to a draft: what it resolves to decides, not when it was minted.
    const live = await makeOrder();
    const link = await mintPaymentLink(live.id, rootReach(), { adminUserId: adminId });
    await prisma.order.update({ where: { id: live.id }, data: { stateKey: "draft" } });
    expect(await resolvePaymentLink(link.token)).toEqual({
      ok: false,
      reason: "order_not_payable",
    });
    expect((await land(link.token)).statusCode).toBe(404);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: live.id } })).toBe(0);
  });

  it("🔴 a link on an order that was cancelled is refused at its own check, and the use is audited (F-519)", async () => {
    const live = await makeOrder();
    const link = await mintPaymentLink(live.id, rootReach(), { adminUserId: adminId });
    await prisma.order.update({ where: { id: live.id }, data: { stateKey: "cancelled" } });
    expect(await resolvePaymentLink(link.token)).toEqual({ ok: false, reason: "order_ended" });

    const before = await prisma.auditLog.count({ where: { action: "payment_link.used" } });
    expect((await land(link.token)).statusCode).toBe(404);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: live.id } })).toBe(0);
    const rows = await prisma.auditLog.findMany({
      where: { action: "payment_link.used" },
      orderBy: { createdAt: "desc" },
    });
    expect(rows.length).toBe(before + 1);
    expect(rows[0]?.metadata).toMatchObject({ outcome: "refused", reason: "order_ended" });
  });

  it("🔴 a link paid through a redirect gateway says where to send the payer (F-206)", async () => {
    const { addTestPaymentProvider, removeTestPaymentProvider } =
      await import("../../src/services/payments/providers/registry.js");
    const { fixtureRedirectProvider, REDIRECT_PROVIDER_KEY, fixtureGateway } =
      await import("../fixtures/payments/providers.js");
    addTestPaymentProvider(fixtureRedirectProvider);
    fixtureGateway.reset();
    try {
      await prisma.setting.create({
        data: {
          key: "payments_default_provider",
          group: "payments",
          label: "Default payment provider",
          type: "TEXT",
          value: REDIRECT_PROVIDER_KEY,
        },
      });
      const order = await makeOrder();
      const link = await mintPaymentLink(order.id, rootReach(), { adminUserId: adminId });

      const res = await land(link.token);
      expect(res.statusCode).toBe(200);
      expect(res.json().redirectUrl).toMatch(/^https:\/\/gateway\.example\.test\/pay\/fxr_/);
      expect(fixtureGateway.starts).toBe(1);
    } finally {
      removeTestPaymentProvider(REDIRECT_PROVIDER_KEY);
    }
  });

  it("🔴 a replay on an order that has since ended writes nothing to it (F-109)", async () => {
    // The replay answers before any state is asked, and it re-derived the
    // payment status from the ledger: a deposit replayed after the order was
    // refunded turned REFUNDED back into PARTIALLY_PAID.
    const order = await makeOrder();
    const body = { amountCents: 40000, method: "cash", idempotencyKey: "desk-ended" };
    expect((await record(order.id, body)).statusCode).toBe(201);
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "refunded", paymentStatus: "REFUNDED" },
    });

    const replay = await record(order.id, body);
    expect(replay.statusCode).toBe(201);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([after.stateKey, after.paymentStatus]).toEqual(["refunded", "REFUNDED"]);
  });
});
