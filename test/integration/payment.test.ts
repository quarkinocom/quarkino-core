import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_123"),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");

// T6.5 — Stripe PaymentIntent creation (card data never on our server).

describe("payment (T6.5)", () => {
  let app: FastifyInstance;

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
    mockStripe.createPaymentIntent.mockResolvedValue({
      id: "pi_1",
      clientSecret: "cs_secret_1",
      status: "requires_payment_method",
    });
    mockStripe.retrievePaymentIntent.mockResolvedValue({
      id: "pi_1",
      clientSecret: "cs_secret_1",
      status: "requires_payment_method",
    });
  });

  /**
   * #862: a guest order carries the hash of the cart token it was placed from,
   * so a fixture that builds one straight through the repository has to give it
   * one — otherwise every request below is refused for the right reason and the
   * scenarios stop testing payment.
   */
  const GUEST_CART_TOKEN = "a-fixture-cart-token-for-the-guest";
  const GUEST_COOKIE = `cart_token=${GUEST_CART_TOKEN}`;

  function makeOrder(userId?: string, over: Record<string, unknown> = {}) {
    return createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: userId ?? null,
      ...(userId ? {} : { guestTokenHash: hashOpaqueToken(GUEST_CART_TOKEN) }),
      email: "buyer@x.com",
      subtotalCents: 120000,
      discountCents: 0,
      shippingCents: 6000,
      totalCents: 126000,
      netCents: 103279,
      vatCents: 22721,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ title: "Bag", unitPriceCents: 120000 }],
      ...over,
    });
  }

  it("creates a PaymentIntent for the order total and returns the client secret", async () => {
    const order = await makeOrder();
    const res = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie: GUEST_COOKIE },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ clientSecret: "cs_secret_1", publishableKey: "pk_test_123" });
    expect(res.headers["cache-control"]).toContain("no-store");

    expect(mockStripe.createPaymentIntent).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 126000, currency: "EUR", orderId: order.id }),
    );
    // The intent id is stored; no card data anywhere.
    const saved = await prisma.order.findUnique({ where: { id: order.id } });
    expect(saved?.paymentIntentId).toBe("pi_1");
    expect(JSON.stringify(saved)).not.toContain("cs_secret_1");
  });

  it("is idempotent — a second pay reuses the existing intent", async () => {
    const order = await makeOrder();
    await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie: GUEST_COOKIE },
    });
    mockStripe.createPaymentIntent.mockClear();

    const again = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie: GUEST_COOKIE },
    });
    expect(again.statusCode).toBe(200);
    expect(mockStripe.createPaymentIntent).not.toHaveBeenCalled();
    expect(mockStripe.retrievePaymentIntent).toHaveBeenCalledWith("pi_1");
  });

  it("refuses to pay an already-paid order (409)", async () => {
    const order = await makeOrder(undefined, {});
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "paid", paymentStatus: "PAID" },
    });
    const res = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie: GUEST_COOKIE },
    });
    expect(res.statusCode).toBe(409);
  });

  it("scopes a user's order — another user gets 404", async () => {
    const owner = await prisma.user.create({ data: { email: "owner@x.com" } });
    const other = await prisma.user.create({ data: { email: "other@x.com" } });
    const order = await makeOrder(owner.id);

    const asOther = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie: `access_token=${app.jwt.sign({ userId: other.id })}` },
    });
    expect(asOther.statusCode).toBe(404);

    const asOwner = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie: `access_token=${app.jwt.sign({ userId: owner.id })}` },
    });
    expect(asOwner.statusCode).toBe(200);
  });

  it("returns 404 for an unknown order", async () => {
    const res = await app.inject({ method: "POST", url: `/checkout/nope/pay` });
    expect(res.statusCode).toBe(404);
  });
});
