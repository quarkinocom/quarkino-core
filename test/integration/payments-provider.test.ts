import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/**
 * M29 T29.24 — the payment-provider seam. Proves the store is no longer tied to
 * one gateway: a provider is chosen from a registry (default a shop setting,
 * falling back to Stripe), every attempt is recorded as a gateway-agnostic
 * PaymentTransaction, and a settled webhook confirms that attempt once. Stripe
 * itself is mocked — the point here is the abstraction over it, not its wire
 * calls (those are covered by payment.test / order-cancel.test).
 */

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_123"),
  refundPaymentIntent: vi.fn(),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { handleStripeEvent } = await import("../../src/services/payments/stripe-webhook.service.js");
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");
const GUEST_CART_TOKEN = "a-fixture-cart-token-for-the-provider-seam";
const registry = await import("../../src/services/payments/providers/index.js");
const { resolveDefaultPaymentProviderKey } =
  await import("../../src/services/payments/payment-provider.service.js");

describe("payment provider seam (T29.24)", () => {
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
  });

  function makeOrder(over: Record<string, unknown> = {}) {
    return createOrder({
      // #862 — a guest order needs the credential it would have been placed
      // with, or every call below is refused for the right reason.
      guestTokenHash: hashOpaqueToken(GUEST_CART_TOKEN),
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
      deliveryType: "PRIVATE_PICKUP",
      lines: [{ title: "Bag", unitPriceCents: 120000 }],
      ...over,
    });
  }

  describe("the registry", () => {
    it("registers Stripe as the built-in provider and can look it up", () => {
      expect(registry.listPaymentProviderKeys()).toContain("stripe");
      expect(registry.getPaymentProvider("stripe")?.label).toBe("Stripe");
      expect(registry.getPaymentProvider("ghost")).toBeUndefined();
    });

    it("hosts a newly registered provider and forgets it on request", () => {
      const fake = {
        key: "mockpay",
        label: "MockPay",
        startPayment: vi.fn(),
        refund: vi.fn(),
      };
      registry.addTestPaymentProvider(fake);
      expect(registry.getPaymentProvider("mockpay")).toBe(fake);
      registry.removeTestPaymentProvider("mockpay");
      expect(registry.getPaymentProvider("mockpay")).toBeUndefined();
    });
  });

  describe("choosing the default provider", () => {
    afterEach(() => registry.removeTestPaymentProvider("mockpay"));

    it("defaults to Stripe, honours a registered setting, ignores an unknown one", async () => {
      expect(await resolveDefaultPaymentProviderKey()).toBe("stripe");

      registry.addTestPaymentProvider({
        key: "mockpay",
        label: "MockPay",
        startPayment: vi.fn(),
        refund: vi.fn(),
      });
      await prisma.setting.create({
        data: {
          key: "payments_default_provider",
          group: "payments",
          label: "Default provider",
          type: "TEXT",
          value: "mockpay",
        },
      });
      expect(await resolveDefaultPaymentProviderKey()).toBe("mockpay");

      // A setting naming a provider that isn't registered falls back to Stripe,
      // so the store can never be left with no way to take money.
      await prisma.setting.update({
        where: { key: "payments_default_provider" },
        data: { value: "vanished" },
      });
      expect(await resolveDefaultPaymentProviderKey()).toBe("stripe");
    });
  });

  it("records a PaymentTransaction for an order payment and mirrors the ref onto the order", async () => {
    const order = await makeOrder();
    const res = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie: `cart_token=${GUEST_CART_TOKEN}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ clientSecret: "cs_secret_1", publishableKey: "pk_test_123" });

    const txn = await prisma.paymentTransaction.findFirstOrThrow({
      where: { relatedType: "order", relatedId: order.id },
    });
    expect(txn).toMatchObject({
      providerKey: "stripe",
      direction: "IN",
      amountMinor: 120000,
      status: "PENDING",
      providerRef: "pi_1",
    });
    const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(dbOrder.paymentProviderKey).toBe("stripe");
    expect(dbOrder.paymentIntentId).toBe("pi_1");
  });

  it("confirms the attempt when payment settles, once (idempotent webhook)", async () => {
    const order = await makeOrder();
    await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie: `cart_token=${GUEST_CART_TOKEN}` },
    });

    const event = {
      id: "evt_1",
      type: "payment_intent.succeeded" as const,
      data: {
        object: {
          id: "pi_1",
          // What Stripe says it received: the settlement compares it (M81 T81.8).
          amount_received: 120000,
          currency: "eur",
          metadata: { orderId: order.id },
        },
      },
    };
    await handleStripeEvent(event);
    let txn = await prisma.paymentTransaction.findFirstOrThrow({ where: { providerRef: "pi_1" } });
    expect(txn.status).toBe("CONFIRMED");
    expect(txn.confirmedAt).not.toBeNull();

    // A replayed webhook does not re-confirm or duplicate.
    await handleStripeEvent(event);
    expect(await prisma.paymentTransaction.count({ where: { providerRef: "pi_1" } })).toBe(1);
    txn = await prisma.paymentTransaction.findFirstOrThrow({ where: { providerRef: "pi_1" } });
    expect(txn.status).toBe("CONFIRMED");
  });
});
