import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";
import { expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_123"),
  refundPaymentIntent: vi.fn(),
  constructWebhookEvent: vi.fn(),
}));
vi.mock("../../../src/lib/stripe/stripe.js", () => mockStripe);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, setSetting, guestCheckout, guestCartWith, ADDRESS } =
  await import("./_fixtures.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * Starting (or resuming) a gateway payment for an order (M30 T30.20, #589).
 *
 * ## A guest order has a credential now — issue #862
 *
 * The ownership check used to read `order.userId && order.userId !== requesterUserId`.
 * A guest order has `userId === null`, so the conjunction was false and the
 * refusal never fired: a caller sending no cookie whatsoever got a 200 and a
 * Stripe client secret for somebody else's order.
 *
 * A guest order now records the hash of the `cart_token` it was placed from —
 * a credential the guest already holds, so nothing new is delivered or lost.
 * S4 is inverted; S4b uses somebody else's valid token; S4c is the documented
 * migration outcome for an order with no credential recorded; S4d is the case
 * that would otherwise be a lockout, a guest who signed in afterwards and whose
 * cart cookie signing in cleared.
 *
 * S5 is the control and matters as much: the same call against a **signed-in**
 * customer's order returns 404, which proves the guard works when it is reached.
 * Without it, a fix that broke ownership entirely would leave S4 green.
 *
 * The card path is the milder half of #862 — a leaked client secret and a
 * stranger paying somebody else's order. The receipt path in `offline.test.ts`
 * is where a shop is robbed.
 *
 * ## Idempotent while unpaid, refused once settled
 *
 * Paying twice must not open two intents: the second call resumes the first
 * through the same provider. S3 asserts one `PaymentTransaction` after two
 * calls, not two 200s — the response is identical either way, so the count is
 * the only thing that separates a resume from a second charge.
 */
describe("POST /checkout/{orderId}/pay — start or resume a gateway payment", () => {
  let app: FastifyInstance;
  let shop: Shop;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    let intent = 0;
    // Distinct intents per call — `PaymentTransaction.providerRef` is unique,
    // and a constant would make the second payment in any test a 500 that reads
    // like a domain refusal.
    mockStripe.createPaymentIntent.mockImplementation(async () => {
      intent += 1;
      return {
        id: `pi_${intent}`,
        clientSecret: `cs_${intent}`,
        status: "requires_payment_method",
      };
    });
    // 🔴 The RESUME path reads the intent back — `stripe.provider.ts` `resume`
    // does `(await retrievePaymentIntent(ref)).clientSecret`. A bare `vi.fn()`
    // returns undefined and that dereference throws, so the second pay call
    // 500s and reads exactly like "resuming a payment is broken". It is the
    // double talking to itself.
    mockStripe.retrievePaymentIntent.mockImplementation(async (id: string) => ({
      id,
      clientSecret: `cs_for_${id}`,
      status: "requires_payment_method",
    }));
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
  });

  const pay = (orderId: string, cookie?: string) =>
    app.inject({
      method: "POST",
      url: `/checkout/${orderId}/pay`,
      ...(cookie ? { headers: { cookie } } : {}),
    });

  /** A signed-in customer's order, for the ownership control. */
  async function memberOrder(email: string) {
    const user = await prisma.user.create({ data: { email } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const { cookie: cartCk } = await guestCartWith(app, `owned-${email}`);
    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: `${cookie}; ${cartCk}` },
      payload: { shippingMethodId: shop.homeMethodId, address: ADDRESS, consentAccepted: true },
    });
    const body = res.json() as { order: { id: string } };
    return { orderId: body.order.id, cookie, userId: user.id };
  }

  it("S1 — an unpaid order gets a client secret and a payment transaction", async () => {
    const { orderId, cookie } = await guestCheckout(app, shop, "payable");

    const res = await pay(orderId, cookie);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const session = res.json() as { clientSecret: string; publishableKey: string };
    expect(session.clientSecret).toBeTruthy();
    expect(session.publishableKey).toBeTruthy();

    // Round-trip: the attempt is a row, not just a response.
    await expectPersisted("paymentTransaction", { relatedId: orderId }, { direction: "IN" });
  });

  it("S2 — a second, different input: a signed-in customer's order pays the same way", async () => {
    const { orderId, cookie } = await memberOrder("member@example.com");

    const res = await pay(orderId, cookie);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect((res.json() as { clientSecret: string }).clientSecret).toBeTruthy();
    await expectPersisted("paymentTransaction", { relatedId: orderId });
  });

  it("🔴 S3 — paying twice resumes; it does not open a second intent", async () => {
    const { orderId, cookie } = await guestCheckout(app, shop, "twice");

    expect((await pay(orderId, cookie)).statusCode).toBe(200);
    expect((await pay(orderId, cookie)).statusCode).toBe(200);

    // 🔴 The count is the only thing that separates a resume from a second
    // charge — both calls answer 200 with a client secret either way.
    expect(
      await prisma.paymentTransaction.count({ where: { relatedId: orderId } }),
      "the second call opened a second payment intent",
    ).toBe(1);
  });

  it("S4 404 — a STRANGER with no cookie cannot pay another guest's order (#862)", async () => {
    // INVERTED. It asserted the 200, because `order.userId &&` short-circuits
    // for a guest order and the refusal never fired. A guest order now carries
    // the hash of the `cart_token` it was placed from, which is a credential the
    // guest already holds.
    const { orderId } = await guestCheckout(app, shop, "victim");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.userId, "the fixture did not make a guest order").toBeNull();
    expect(order.guestTokenHash, "the order recorded no credential").toBeTruthy();

    // No cookie of any kind: no session, no cart token, nothing.
    expectError(await pay(orderId), 404);
    // 404 and not 403 — a 403 would confirm the id names a real order, which is
    // the one bit an attacker holding a leaked id is missing.
    await expectRowCount("paymentTransaction", { relatedId: orderId }, 0);
  });

  it("S4b 404 — somebody ELSE's cart token is not this order's credential", async () => {
    // The sharper half. A stranger who has a cart of their own holds a valid
    // `cart_token`; it is simply not THIS one, and a guard that checked for the
    // presence of a token rather than its value would pass S4 and fail here.
    const { orderId } = await guestCheckout(app, shop, "victim-b");
    const { cookie: someoneElse } = await guestCartWith(app, "bystander");

    expectError(await pay(orderId, someoneElse), 404);
    await expectRowCount("paymentTransaction", { relatedId: orderId }, 0);
  });

  it("S4c 404 — a guest order placed before #862 has no credential and no guest may act", async () => {
    // The documented migration outcome (`docs/api-versioning.md`): the column
    // cannot be backfilled, because an order does not reference the cart it came
    // from. Such an order is settled by an operator through a payment link.
    const { orderId, cookie } = await guestCheckout(app, shop, "legacy");
    await prisma.order.update({ where: { id: orderId }, data: { guestTokenHash: null } });

    expectError(await pay(orderId, cookie), 404);
  });

  it("S4d 200 — a signed-in customer may pay the guest order placed with their address", async () => {
    // Signing in MERGES and clears the guest cart cookie, so without this a
    // guest who ordered and then created an account would lose their own order.
    // The address is read off the session rather than supplied by the caller —
    // it is not "email is a credential", it is the mailbox the sign-in proved.
    const { orderId } = await guestCheckout(app, shop, "became-a-member", "joins@example.com");
    const user = await prisma.user.create({
      data: { email: "joins@example.com", emailVerifiedAt: new Date() },
    });

    const res = await pay(orderId, `access_token=${app.jwt.sign({ userId: user.id })}`);

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  });

  it("S4e 404 🔒 — an account whose address was never proved may not pay a guest order placed with it (F-089)", async () => {
    // An operator may create an account, or change its address, with one
    // nobody confirmed, and the phone-code door signs it in without asking.
    const { orderId } = await guestCheckout(app, shop, "unproved-address", "unproved@example.com");
    const user = await prisma.user.create({ data: { email: "unproved@example.com" } });

    const res = await pay(orderId, `access_token=${app.jwt.sign({ userId: user.id })}`);

    expect(res.statusCode, res.body.slice(0, 200)).toBe(404);
  });

  it("🔴 S5 — the control: the same stranger CANNOT pay a signed-in customer's order", async () => {
    const { orderId } = await memberOrder("protected@example.com");

    // 🔴 This is what proves the guard exists and works when it is reached — and
    // it is what stops a fix that removed ownership entirely from leaving S4
    // green with nobody noticing.
    expectError(await pay(orderId), 404);
    // And another signed-in customer is refused too.
    const other = await prisma.user.create({ data: { email: "other@example.com" } });
    expectError(await pay(orderId, `access_token=${app.jwt.sign({ userId: other.id })}`), 404);
  });

  it("S6 — an unknown order id is a 404, indistinguishable from a foreign one", async () => {
    const { orderId } = await memberOrder("compare@example.com");
    const unknown = await pay("order-that-never-existed");
    const foreign = await pay(orderId);

    expectError(unknown, 404);
    expectError(foreign, 404);
    // Identical bodies: a difference here would confirm which ids are real.
    expect(unknown.json()).toEqual(foreign.json());
  });

  it("S7 — an order that is already settled is a 409, not a second charge", async () => {
    const { orderId, cookie } = await guestCheckout(app, shop, "settled");
    await prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: "PAID", stateKey: "paid" },
    });

    expectError(await pay(orderId, cookie), 409);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: orderId } })).toBe(0);
  });

  it("🔴 S7b 503 — an order stored against a provider this build does not have is the INSTANCE's fault (#1098)", async () => {
    // The customer named nothing: resuming an attempt goes through the provider
    // that BEGAN it, which is the order's stored column. This answered 400 —
    // "your request is wrong" to someone who had typed no provider at all. 503
    // says the true thing, "this way to pay is not available", which a customer
    // can act on by choosing another.
    const { orderId, cookie } = await guestCheckout(app, shop, "ghost-gateway");
    await prisma.order.update({
      where: { id: orderId },
      data: {
        paymentIntentId: "pi_begun_elsewhere",
        paymentProviderKey: "a_gateway_nobody_registered",
      },
    });

    const res = await pay(orderId, cookie);
    const envelope = expectError(res, 503, "SERVICE_UNAVAILABLE");
    // No field is claimed for a value the caller did not supply.
    expect(envelope.details).toBeUndefined();
    expect(envelope.message).toBe("That payment method isn't available.");
    // And nothing was started or resumed anywhere else in its place.
    expect(mockStripe.createPaymentIntent).not.toHaveBeenCalled();
    expect(mockStripe.retrievePaymentIntent).not.toHaveBeenCalled();
    expect(await prisma.paymentTransaction.count({ where: { relatedId: orderId } })).toBe(0);
  });

  it("S8 — a payment session is private and must never be cached", async () => {
    const { orderId, cookie } = await guestCheckout(app, shop, "nocache");
    const res = await pay(orderId, cookie);
    // It carries a client secret; a shared cache holding this would hand one
    // customer's payment session to the next caller.
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.headers["cache-control"]).toContain("private");
  });

  it("S9 — the endpoint carries its own rate limit, tighter than the deployment ceiling", async () => {
    const { orderId, cookie } = await guestCheckout(app, shop, "limited");
    const res = await pay(orderId, cookie);
    // 20/minute (D49.6), chosen for checkout rather than inherited. Asserted
    // through the header rather than by exhausting it: 21 requests would leave
    // every later scenario in this file sharing a spent allowance, and the
    // limiter's state is not reset between tests the way the database is.
    expect(res.headers["x-ratelimit-limit"]).toBe("20");
  });
});
