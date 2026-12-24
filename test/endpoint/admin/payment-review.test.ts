import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn, asBareAdmin, giveSystemRole } =
  await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { createPaymentTransaction, claimPaymentTransaction } =
  await import("../../../src/repositories/payments/payment-transaction.repository.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");
const { createWalletDeposit } =
  await import("../../../src/repositories/wallet/wallet-deposit.repository.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * Two desks at one queue (M81 T81.8 AC16), in an instance WITH a shop.
 *
 * An order's payment is settled by a holder of `orders.create`, as it always
 * was: settling it moves an order. Every other payment is settled by a holder
 * of `payments:review`, which this task added. Each is refused the other's,
 * in both directions, with a 403 and with nothing written. That is the whole
 * reason for a second capability: before it, the operator who may move an
 * order could also credit a wallet from a receipt, and in an instance without
 * a shop nobody could do either.
 *
 * `asAdminWithCapability` mints a role holding exactly what is named, so each
 * operator here holds one of the two rights and provably not the other.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
});

/** Holds `orders.create` (through `orders:manage`) and not `payments:review`. */
const orderDesk = () => asAdminWithCapability(app, ["orders:manage"]);
/** Holds `payments:review` and no permission on an order. */
const paymentsDesk = () => asAdminWithCapability(app, ["payments:review"]);

/** A claimed receipt against an unpaid order. */
async function orderPayment(number: string) {
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: number, unitPriceCents: 10000 }],
  });
  const tx = await createPaymentTransaction({
    organizationId: "org_root",
    providerKey: "offline",
    amountMinor: 10000,
    currencyCode: "EUR",
    relatedType: "order",
    relatedId: order.id,
    idempotencyKey: `review-order-${number}`,
  });
  await claimPaymentTransaction(tx.id, { bankRef: `bank-${number}` });
  return { order, tx };
}

/** A claimed receipt against a wallet top-up: a payment that is not an order's. */
async function topUpPayment(email: string) {
  const user = await prisma.user.create({ data: { email } });
  const wallet = await walletRepo.ensureWallet({
    ownerUserId: user.id,
    currencyCode: "EUR",
    code: "main",
    title: "Main",
    isDefault: true,
  });
  const deposit = await createWalletDeposit({
    walletId: wallet.id,
    amountMinor: 4000,
    currencyCode: "EUR",
  });
  const tx = await createPaymentTransaction({
    organizationId: null,
    providerKey: "offline",
    amountMinor: 4000,
    currencyCode: "EUR",
    relatedType: "wallet_deposit",
    relatedId: deposit.id,
    userId: user.id,
    idempotencyKey: `review-deposit-${deposit.id}`,
  });
  await claimPaymentTransaction(tx.id, { bankRef: "bank-topup" });
  return { wallet, deposit, tx };
}

const act = (cookie: string, id: string, action: "confirm" | "reject", body?: unknown) =>
  app.inject({
    method: "POST",
    url: `/admin/payments/transactions/${id}/${action}`,
    headers: { cookie },
    ...(body === undefined ? {} : { payload: body as never }),
  });
const balanceOf = async (walletId: string) =>
  (await walletRepo.getWalletSummary(walletId))?.settledMinor;

describe("POST /admin/payments/transactions/{id}/confirm — AC16, which desk may confirm which payment", () => {
  it("AC16 — a holder of orders.create confirms an order's payment, and is refused a top-up's (403)", async () => {
    const admin = await orderDesk();
    const { order, tx } = await orderPayment("R-1");
    const topUp = await topUpPayment("payer-1@example.test");

    const own = await act(admin.cookie, tx.id, "confirm");
    const others = await act(admin.cookie, topUp.tx.id, "confirm");

    expect(own.statusCode, own.body.slice(0, 300)).toBe(200);
    await expectPersisted("paymentTransaction", { id: tx.id }, { status: "CONFIRMED" });
    await expectPersisted("order", { id: order.id }, { paymentStatus: "PAID" });
    expectError(others, 403, "FORBIDDEN");
    await expectPersisted("paymentTransaction", { id: topUp.tx.id }, { status: "CLAIMED" });
    await expectPersisted("walletDeposit", { id: topUp.deposit.id }, { status: "PENDING" });
    expect(await balanceOf(topUp.wallet.id)).toBe(0);
  });

  it("AC16 — the reverse: a holder of payments:review confirms a top-up's payment, and is refused an order's (403)", async () => {
    const admin = await paymentsDesk();
    const { order, tx } = await orderPayment("R-2");
    const topUp = await topUpPayment("payer-2@example.test");

    const own = await act(admin.cookie, topUp.tx.id, "confirm");
    const others = await act(admin.cookie, tx.id, "confirm");

    expect(own.statusCode, own.body.slice(0, 300)).toBe(200);
    await expectPersisted("paymentTransaction", { id: topUp.tx.id }, { status: "CONFIRMED" });
    await expectPersisted("walletDeposit", { id: topUp.deposit.id }, { status: "PAID" });
    expect(await balanceOf(topUp.wallet.id)).toBe(4000);
    expectError(others, 403, "FORBIDDEN");
    await expectPersisted("paymentTransaction", { id: tx.id }, { status: "CLAIMED" });
    await expectPersisted("order", { id: order.id }, { paymentStatus: "PENDING" });
  });

  it("an operator who holds both confirms both; one who holds neither is refused at the door", async () => {
    const both = await asAdminWithCapability(app, ["orders:manage", "payments:review"]);
    const neither = await asAdminWithCapability(app, ["users:manage"]);
    const { tx } = await orderPayment("R-3");
    const topUp = await topUpPayment("payer-3@example.test");

    expectError(await act(neither.cookie, tx.id, "confirm"), 403, "FORBIDDEN");
    expectError(await act(neither.cookie, topUp.tx.id, "confirm"), 403, "FORBIDDEN");
    expect((await act(both.cookie, tx.id, "confirm")).statusCode).toBe(200);
    expect((await act(both.cookie, topUp.tx.id, "confirm")).statusCode).toBe(200);
  });

  it("nobody lost the action: the fulfilment role, which settled every receipt before, still settles both", async () => {
    const admin = await asBareAdmin(app);
    await giveSystemRole(admin.id, "fulfillment");
    const { tx } = await orderPayment("R-4");
    const topUp = await topUpPayment("payer-4@example.test");

    expect((await act(admin.cookie, tx.id, "confirm")).statusCode).toBe(200);
    expect((await act(admin.cookie, topUp.tx.id, "confirm")).statusCode).toBe(200);
    expect(await balanceOf(topUp.wallet.id)).toBe(4000);
  });
});

describe("🔴 a payment that is not the acting organisation's (#222)", () => {
  /** An operator with every right over payments, in an organisation of their own. */
  async function seller() {
    const shop = await prisma.organization.create({ data: { key: "seller", name: "Seller" } });
    return asOperatorIn(app, shop, ["orders:manage", "payments:review"]);
  }

  it("a top-up is neither confirmed, nor refused, nor its receipt read, by one organisation's operator", async () => {
    const { headers } = await seller();
    const topUp = await topUpPayment("seller-friend@example.test");
    const unknown = await app.inject({
      method: "POST",
      url: "/admin/payments/transactions/nothing-here/confirm",
      headers,
    });
    for (const [method, action] of [
      ["POST", "confirm"],
      ["POST", "reject"],
      ["GET", "receipt"],
    ] as const) {
      const res = await app.inject({
        method,
        url: `/admin/payments/transactions/${topUp.tx.id}/${action}`,
        headers,
        ...(action === "reject" ? { payload: { reason: "no" } } : {}),
      });
      expect(res.statusCode, `${action}: ${res.body}`).toBe(404);
      // As for a payment that does not exist: which of the two is not said.
      expect(res.json()).toEqual(unknown.json());
    }
    await expectPersisted("paymentTransaction", { id: topUp.tx.id }, { status: "CLAIMED" });
    await expectPersisted("walletDeposit", { id: topUp.deposit.id }, { status: "PENDING" });
    expect(await balanceOf(topUp.wallet.id)).toBe(0);

    // The instance's own desk still settles it.
    const desk = await paymentsDesk();
    expect((await act(desk.cookie, topUp.tx.id, "confirm")).statusCode).toBe(200);
    expect(await balanceOf(topUp.wallet.id)).toBe(4000);
  });

  it("the ways to pay, and the credentials of a gateway, are not one organisation's to read or change", async () => {
    const shop = await prisma.organization.create({ data: { key: "seller-2", name: "Seller" } });
    const tenant = await asOperatorIn(app, shop, ["settings:manage"]);
    const method = await prisma.paymentMethod.create({
      data: { key: "bank", title: "Bank", providerKey: "offline", isOffline: true },
    });
    const one = `/admin/payments/methods/${method.id}`;
    const asked = [
      { method: "GET", url: "/admin/payments/methods" },
      { method: "GET", url: one },
      { method: "PATCH", url: one, payload: { title: "Mine" } },
      { method: "DELETE", url: one },
    ] as const;
    for (const request of asked) {
      const res = await app.inject({ ...request, headers: tenant.headers });
      expect(res.statusCode, `${request.method} ${request.url}`).toBe(403);
      expect(res.json().error.key).toBe("payment.methods_instance_only");
    }
    await expectPersisted("paymentMethod", { id: method.id }, { title: "Bank", deletedAt: null });
    const own = await asAdminWithCapability(app, ["settings:manage"]);
    const read = await app.inject({ url: one, headers: { cookie: own.cookie } });
    expect(read.statusCode, read.body).toBe(200);
  });
});

describe("PUT /admin/roles/{id}/capabilities — the desk is granted in the role editor", () => {
  it("grants payments:review to a custom role, and its holder passes the review guard and no other", async () => {
    const owner = await asAdminWithCapability(app, ["users:manage", "payments:review"]);
    const role = await prisma.role.create({
      data: { key: "receipts_desk", name: "Receipts desk", level: 0 },
    });

    const granted = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      headers: { cookie: owner.cookie },
      payload: { capabilities: ["payments:review"] },
    });

    expect(granted.statusCode, granted.body.slice(0, 300)).toBe(200);
    expect(
      await prisma.roleCapability.findMany({
        where: { roleId: role.id },
        select: { capability: true, scope: true },
      }),
    ).toEqual([{ capability: "payments:review", scope: null }]);

    // A person whose only role is the custom one: the queue is theirs for what
    // is not an order's, and an order's payment is still refused them.
    const clerk = await asBareAdmin(app);
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });
    await invalidateUser(clerk.id);
    const { tx } = await orderPayment("R-7");
    const topUp = await topUpPayment("payer-7@example.test");

    expect((await act(clerk.cookie, topUp.tx.id, "confirm")).statusCode).toBe(200);
    expect(await balanceOf(topUp.wallet.id)).toBe(4000);
    expectError(await act(clerk.cookie, tx.id, "confirm"), 403, "FORBIDDEN");
    await expectPersisted("paymentTransaction", { id: tx.id }, { status: "CLAIMED" });
  });
  it("a custom role holding only orders:manage keeps an order's payment and is refused one that is not an order's", async () => {
    const owner = await asAdminWithCapability(app, ["users:manage", "orders:manage"]);
    const role = await prisma.role.create({
      data: { key: "order_clerks", name: "Order clerks", level: 0 },
    });
    const granted = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      headers: { cookie: owner.cookie },
      payload: { capabilities: ["orders:manage"] },
    });
    expect(granted.statusCode, granted.body.slice(0, 300)).toBe(200);
    const clerk = await asBareAdmin(app);
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });
    await invalidateUser(clerk.id);
    const { order, tx } = await orderPayment("R-8");
    const topUp = await topUpPayment("payer-8@example.test");

    // What the upgrade leaves a custom role: the order's payment, as before.
    expect((await act(clerk.cookie, tx.id, "confirm")).statusCode).toBe(200);
    await expectPersisted("order", { id: order.id }, { paymentStatus: "PAID" });
    // And what it no longer carries, until an operator grants `payments:review`.
    expectError(await act(clerk.cookie, topUp.tx.id, "confirm"), 403, "FORBIDDEN");
    expectError(await act(clerk.cookie, topUp.tx.id, "reject", { reason: "No." }), 403);
    await expectPersisted("paymentTransaction", { id: topUp.tx.id }, { status: "CLAIMED" });
    expect(await balanceOf(topUp.wallet.id)).toBe(0);
  });
});

describe("POST /admin/payments/transactions/{id}/reject — AC16, which desk may refuse which payment", () => {
  it("AC16 — each desk refuses its own kind's payment and is refused the other's (403), both directions", async () => {
    const orders = await orderDesk();
    const payments = await paymentsDesk();
    const { order, tx } = await orderPayment("R-5");
    const topUp = await topUpPayment("payer-5@example.test");

    expectError(await act(orders.cookie, topUp.tx.id, "reject", { reason: "No." }), 403);
    expectError(await act(payments.cookie, tx.id, "reject", { reason: "No." }), 403);
    await expectPersisted("paymentTransaction", { id: tx.id }, { status: "CLAIMED" });
    await expectPersisted("paymentTransaction", { id: topUp.tx.id }, { status: "CLAIMED" });

    // An order's refusal keeps the contract it had: the reason is optional.
    expect((await act(orders.cookie, tx.id, "reject", {})).statusCode).toBe(200);
    await expectPersisted("paymentTransaction", { id: tx.id }, { status: "FAILED" });
    await expectPersisted("order", { id: order.id }, { paymentStatus: "PENDING" });
    // A top-up's must say why: the payer is told.
    expectError(await act(payments.cookie, topUp.tx.id, "reject", {}), 422, "VALIDATION_FAILED");
    expect(
      (await act(payments.cookie, topUp.tx.id, "reject", { reason: "Not our account." }))
        .statusCode,
    ).toBe(200);
    await expectPersisted(
      "paymentTransaction",
      { id: topUp.tx.id },
      { status: "FAILED", reason: "Not our account." },
    );
    await expectPersisted("walletDeposit", { id: topUp.deposit.id }, { status: "FAILED" });
    expect(await balanceOf(topUp.wallet.id)).toBe(0);
  });
});

describe("GET /admin/payments/transactions — AC16, what each desk is shown", () => {
  const list = async (cookie: string) =>
    (
      (
        await app.inject({
          method: "GET",
          url: "/admin/payments/transactions",
          headers: { cookie },
        })
      ).json() as { transactions: { id: string; relatedType: string }[] }
    ).transactions
      .map((row) => row.relatedType)
      .sort();

  it("a holder of either right reads the queue; payments:review alone is not shown the shop's orders", async () => {
    await orderPayment("R-6");
    await topUpPayment("payer-6@example.test");

    // The order desk reads the whole ledger, as it did before this task.
    expect(await list((await orderDesk()).cookie)).toEqual(["order", "wallet_deposit"]);
    expect(await list((await paymentsDesk()).cookie)).toEqual(["wallet_deposit"]);
    const neither = await asAdminWithCapability(app, ["users:manage"]);
    expectError(
      await app.inject({
        method: "GET",
        url: "/admin/payments/transactions",
        headers: { cookie: neither.cookie },
      }),
      403,
      "FORBIDDEN",
    );
  });
});
