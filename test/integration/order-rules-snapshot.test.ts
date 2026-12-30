import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn().mockResolvedValue({
    id: "pi_test",
    clientSecret: "cs_test",
    status: "requires_payment_method",
  }),
  retrievePaymentIntent: vi.fn().mockResolvedValue({
    id: "pi_test",
    clientSecret: "cs_test",
    status: "requires_payment_method",
  }),
  refundPaymentIntent: vi.fn().mockResolvedValue(undefined),
  getPublishableKey: vi.fn().mockReturnValue("pk_test"),
}));
vi.mock("../../src/lib/stripe/stripe.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/stripe/stripe.js")>()),
  ...mockStripe,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");

/**
 * M29 T29.14 — an order carries the rules that made it.
 *
 * The test that matters most is at the top of the second block: place an order
 * at 22%, change the shop to 10%, and everything about that order — its
 * numbers, its invoice, the money a refund sends back — must still be 22%.
 */
describe("order rules snapshot (T29.14)", () => {
  let app: FastifyInstance;
  let homeMethodId: string;

  const address = {
    firstName: "Giulia",
    lastName: "Rossi",
    address1: "Via Roma 1",
    city: "Milano",
    zip: "20100",
    countryCode: "IT",
  };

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
    await seedShop();
  });

  let taxRateId = "";

  async function seedShop(percent = 22, values: Record<string, unknown> = {}) {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE", ...values } } },
      },
    });
    await prisma.country.createMany({
      data: [{ code: "IT", name: "Italy", isEu: true }],
      skipDuplicates: true,
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const world = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    const rate = await prisma.taxRate.create({
      data: {
        taxClassId: standard.id,
        taxZoneId: world.id,
        name: `VAT ${percent}%`,
        components: [{ key: "vat", label: "VAT", percent }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    taxRateId = rate.id;

    const zone = await prisma.shippingZone.create({
      data: { name: "EU", matchesUnion: true, countryCodes: [] },
    });
    const method = await prisma.shippingMethod.create({
      data: { title: "Express", courier: "DHL", deliveryType: "HOME_DELIVERY", enabled: true },
    });
    await prisma.shippingRate.create({
      data: { methodId: method.id, zoneId: zone.id, amountMinor: 0 },
    });
    homeMethodId = method.id;

    await bustCurrencyCache();
    await bustSaleRules();
  }

  /** Change the shop's rate after the fact — what an owner does in the panel. */
  async function changeRateTo(percent: number) {
    await prisma.taxRate.update({
      where: { id: taxRateId },
      data: { components: [{ key: "vat", label: "VAT", percent }] },
    });
    await bustSaleRules();
  }

  let seq = 0;
  async function placeOrder(over: Record<string, unknown> = {}) {
    seq += 1;
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const piece = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Piece ${seq}`,
        slug: `piece-${seq}`,
        status: "PUBLISHED",
        data: { price_cents: 122000, availability: "in_stock" },
      },
    });
    const user = await prisma.user.create({ data: { email: `buyer-${seq}@x.com` } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: auth },
      payload: { productId: piece.id },
    });
    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: auth },
      payload: { shippingMethodId: homeMethodId, address, consentAccepted: true, ...over },
    });
    return { res, auth, userId: user.id, pieceId: piece.id };
  }

  describe("AC1 — the order is computed from the resolved rules", () => {
    it("backs the configured rate out of an inclusive price", async () => {
      const { res } = await placeOrder();
      expect(res.statusCode).toBe(201);
      const order = res.json().order;
      expect(order).toMatchObject({
        subtotalCents: 122000,
        totalCents: 122000,
        netCents: 100000,
        vatCents: 22000,
        currency: "EUR",
      });

      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
        include: { lines: true },
      });
      // The per-line split is frozen too, and sums to the order.
      expect(row.lines[0]).toMatchObject({ netCents: 100000, taxCents: 22000 });
      expect(row.taxBreakdown).toMatchObject([{ key: "vat", percent: 22, amountMinor: 22000 }]);
    });

    it("freezes the rules that produced it", async () => {
      const { res } = await placeOrder();
      const row = await prisma.order.findUniqueOrThrow({ where: { id: res.json().order.id } });
      const snapshot = row.rulesSnapshot as Record<string, unknown>;
      expect(snapshot).toMatchObject({
        version: 1,
        currency: { code: "EUR", minorUnit: 2 },
        money: { taxBehavior: "INCLUSIVE", rounding: "per_line" },
      });
      // The tax reasoning is there in full, so an auditor can follow it.
      expect((snapshot.tax as { rates: Record<string, unknown[]> }).rates.default).toMatchObject([
        { key: "vat", percent: 22 },
      ]);
      expect(row.workflowVersion).toBeGreaterThanOrEqual(1);
    });
  });

  describe("AC2 — the snapshot survives a rule change", () => {
    it("keeps 22% on the order, its invoice and its refund after the shop moves to 10%", async () => {
      const { res, auth, userId } = await placeOrder();
      const orderId = res.json().order.id;

      // Settle it so an invoice exists, then change the shop's rate.
      await prisma.order.update({
        where: { id: orderId },
        data: { paymentStatus: "PAID", paidAt: new Date(), paymentIntentId: "pi_1" },
      });
      await transitionOrder(orderId, "paid", { kind: "system", reason: "test" }).catch(
        () => undefined,
      );
      await changeRateTo(10);

      // 1. The order still says what it said.
      const stored = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      expect(stored.vatCents).toBe(22000);
      expect(stored.netCents).toBe(100000);

      // 2. The invoice prints the rate it was issued with, not today's.
      const invoice = await app.inject({
        method: "GET",
        url: `/me/orders/${orderId}/invoice`,
        headers: { cookie: auth },
      });
      expect(invoice.statusCode).toBe(200);
      expect(invoice.json().invoice.totals).toMatchObject({
        vatCents: 22000,
        vatRatePercent: 22,
      });
      expect(invoice.json().invoice.taxBreakdown).toMatchObject([{ key: "vat", percent: 22 }]);

      // 3. A refund sends back the tax that was actually charged.
      await prisma.order.update({ where: { id: orderId }, data: { userId } });
      await transitionOrder(orderId, "refunded", { kind: "system", reason: "test" });
      expect(mockStripe.refundPaymentIntent).toHaveBeenCalledWith(
        "pi_1",
        122000,
        `refund:order:${orderId}:0:122000`,
      );

      const refunded = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      expect(refunded.refundedCents).toBe(122000);
    });

    it("AC5 — a partial refund takes its proportional share and never exceeds the balance", async () => {
      const { res } = await placeOrder();
      const orderId = res.json().order.id;
      await prisma.order.update({
        where: { id: orderId },
        data: { paymentStatus: "PAID", paidAt: new Date(), paymentIntentId: "pi_2" },
      });
      await transitionOrder(orderId, "paid", { kind: "system", reason: "test" }).catch(
        () => undefined,
      );

      await transitionOrder(
        orderId,
        "refunded",
        { kind: "system", reason: "test" },
        { refundAmountMinor: 61000 },
      );
      expect(mockStripe.refundPaymentIntent).toHaveBeenCalledWith(
        "pi_2",
        61000,
        `refund:order:${orderId}:0:61000`,
      );
      expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).refundedCents).toBe(
        61000,
      );
    });
  });

  describe("AC3/AC10 — what Stripe is told, and what the client is not", () => {
    it("passes the frozen behaviour, currency and tax breakdown", async () => {
      await bustSaleRules();
      const { res, auth } = await placeOrder();
      const orderId = res.json().order.id;

      const payment = await app.inject({
        method: "POST",
        url: `/checkout/${orderId}/pay`,
        headers: { cookie: auth },
      });
      expect(payment.statusCode).toBe(200);
      // Since T29.24 the payment goes through the provider seam: the frozen tax
      // facts travel to the gateway as metadata (strings), not top-level fields.
      expect(mockStripe.createPaymentIntent).toHaveBeenCalledWith(
        expect.objectContaining({
          amountCents: 122000,
          currency: "EUR",
          metadata: expect.objectContaining({
            orderId,
            taxBehavior: "inclusive",
            taxAmountMinor: "22000",
            taxSummary: "vat 22%",
          }),
        }),
      );
    });

    it("🔒 never puts the snapshot on the wire", async () => {
      const { res, auth } = await placeOrder();
      const orderId = res.json().order.id;
      const read = await app.inject({
        method: "GET",
        url: `/me/orders/${orderId}`,
        headers: { cookie: auth },
      });
      const wire = JSON.stringify(read.json());
      expect(wire).not.toContain("rulesSnapshot");
      expect(wire).not.toContain("basisUsed"); // a place-of-supply internal
      expect(wire).not.toContain("vatIdCountry");
    });

    it("🔒 a client cannot assert one", async () => {
      const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      const piece = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "Smuggle",
          slug: "smuggle",
          status: "PUBLISHED",
          data: { price_cents: 122000, availability: "in_stock" },
        },
      });
      const user = await prisma.user.create({ data: { email: "smuggler@x.com" } });
      const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
      await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie: auth },
        payload: { productId: piece.id },
      });
      const res = await app.inject({
        method: "POST",
        url: "/checkout",
        headers: { cookie: auth },
        payload: {
          shippingMethodId: homeMethodId,
          address,
          consentAccepted: true,
          rulesSnapshot: { version: 1, money: { taxBehavior: "NONE" } },
        },
      });
      // Until BUG-API-01 the undeclared `rulesSnapshot` was stripped and the
      // order was created correctly priced — the smuggling failed, silently.
      // It is now refused outright, and no order exists at all.
      expect(res.statusCode).toBe(400);
      expect(res.json().error.details.fields).toHaveProperty("rulesSnapshot");
      expect(await prisma.order.count()).toBe(0);
    });
  });

  describe("AC7 — a rule change between the quote and the order", () => {
    it("refuses rather than charging a total the customer never saw", async () => {
      const { res } = await placeOrder({ expectedTotalMinor: 99999 });
      expect(res.statusCode).toBe(409);
      expect(res.json().error?.message ?? res.json().message).toContain("1,220.00");
      // Nothing was created.
      expect(await prisma.order.count()).toBe(0);
    });

    it("accepts the order when the total is still what was quoted", async () => {
      const { res } = await placeOrder({ expectedTotalMinor: 122000 });
      expect(res.statusCode).toBe(201);
    });
  });
});
