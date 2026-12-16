import { createHmac } from "node:crypto";
import { giveSystemRole } from "../helpers/actors.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

// Mock only the network calls; keep constructWebhookEvent real so the webhook
// is genuinely signature-verified end to end.
const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_x"),
}));
vi.mock("../../src/lib/stripe/stripe.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/stripe/stripe.js")>()),
  ...mockStripe,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { shippingFixture } = await import("../fixtures/shipping.js");

// T6.10 — the full M6 flow: resolve offers → checkout → pay → webhook → sold →
// admin advances the 4 stages → delivered → invoice data.

const SECRET = "whsec_test_secret";

function signedWebhook(app: FastifyInstance, event: object) {
  const payload = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", SECRET).update(`${t}.${payload}`).digest("hex");
  return app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` },
    payload,
  });
}

describe("M6 full flow (T6.10)", () => {
  let app: FastifyInstance;
  let userCookie: string;
  let adminCookie: string;
  let homeMethodId: string;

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

    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    homeMethodId = (await shippingFixture()).methods.express;

    // Legal settings for the invoice.
    await prisma.setting.createMany({
      data: [
        {
          key: "legal_name",
          group: "legal",
          label: "Legal name",
          type: "TEXT",
          value: "Demo Company SRL",
        },
        { key: "vat_number", group: "legal", label: "VAT", type: "TEXT", value: "IT12345678901" },
        {
          key: "legal_address",
          group: "legal",
          label: "Address",
          type: "TEXT",
          value: "Via Roma 1, Milano",
        },
      ],
    });

    const user = await prisma.user.create({ data: { email: "buyer@x.com" } });
    userCookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  async function makeProduct() {
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Bag",
        slug: `bag-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: { price_cents: 122000, availability: "in_stock", reference: "REF-BAG-1" },
      },
    });
  }

  function availabilityOf(entryId: string) {
    return prisma.entry
      .findUnique({ where: { id: entryId } })
      .then((e) => (e?.data as { availability?: string })?.availability);
  }

  const address = {
    firstName: "Sofia",
    lastName: "Ricci",
    address1: "Via Roma 1",
    city: "Rome",
    zip: "00100",
    countryCode: "IT",
  };

  it("carries a piece from offers all the way to a paid, delivered, invoiced order", async () => {
    const product = await makeProduct();

    // 1) Offers for an EU destination — home delivery is free, pickup is offered.
    const offers = await app.inject({ method: "GET", url: "/shipping/offers?country=IT" });
    expect(offers.statusCode).toBe(200);
    expect(offers.json().offers.every((o: { amountMinor: number }) => o.amountMinor === 0)).toBe(
      true,
    );

    // 2) Add the piece to the user's cart.
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: userCookie },
      payload: { productId: product.id },
    });

    // 3) Checkout (home delivery, EU → free shipping) → a pending_payment order.
    const checkout = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: userCookie },
      payload: { shippingMethodId: homeMethodId, address, consentAccepted: true },
    });
    expect(checkout.statusCode).toBe(201);
    const order = checkout.json().order;
    expect(order.status).toBe("pending_payment");
    expect(order.shippingCents).toBe(0);
    // VAT backed out of the €1220.00 inclusive total.
    expect(order.netCents + order.vatCents).toBe(order.totalCents);
    expect(await availabilityOf(product.id)).toBe("reserved");

    // 4) Start payment — a client secret comes back, the intent id is stored.
    const pay = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie: userCookie },
      payload: {},
    });
    expect(pay.statusCode).toBe(200);
    expect(pay.json().clientSecret).toBe(`pi_${order.id}_secret`);

    // 5) Stripe confirms payment via the signed webhook → PAID + piece sold + email.
    const hook = await signedWebhook(app, {
      id: "evt_1",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: `pi_${order.id}`,
          // What Stripe says it received: the settlement compares it (M81 T81.8).
          // This instance has no currency configured, so the order's is the
          // placeholder the ledger recorded for the attempt.
          amount_received: order.totalCents,
          currency: "xxx",
          metadata: { orderId: order.id },
        },
      },
    });
    expect(hook.statusCode).toBe(200);
    expect(await availabilityOf(product.id)).toBe("sold");
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "order.confirmation",
      expect.anything(),
      expect.anything(),
    );

    // 6) Admin advances the four fulfillment stages.
    for (const status of ["handed_to_courier", "shipped", "out_for_delivery", "delivered"]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/orders/${order.id}/status`,
        headers: { cookie: adminCookie },
        payload: status === "SHIPPED" ? { status, trackingCode: "TRK-1" } : { status },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().order.status).toBe(status);
    }

    // 7) Invoice data — net/VAT split + legal entity fields + a stable number.
    const invoice = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/invoice`,
      headers: { cookie: userCookie },
    });
    expect(invoice.statusCode).toBe(200);
    const inv = invoice.json().invoice;
    expect(inv.invoiceNumber).toMatch(/^INV-\d{4}-\d{6}$/);
    expect(inv.seller.legalName).toBe("Demo Company SRL");
    expect(inv.seller.vatNumber).toBe("IT12345678901");
    expect(inv.customer.name).toBe("Sofia Ricci");
    expect(inv.totals.netCents + inv.totals.vatCents).toBe(inv.totals.totalCents);
    // The rate is DERIVED from the frozen money since M29 T29.14, so it states
    // what this shop actually charged — nothing, having configured no tax.
    expect(inv.totals.vatRatePercent).toBe(0);
    expect(inv.totals.vatCents).toBe(0);
    expect(inv.taxBreakdown).toEqual([]);

    // The invoice number is stable across a second request.
    const again = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/invoice`,
      headers: { cookie: userCookie },
    });
    expect(again.json().invoice.invoiceNumber).toBe(inv.invoiceNumber);
  });

  it("refuses an invoice before the order is paid (409)", async () => {
    const product = await makeProduct();
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: userCookie },
      payload: { productId: product.id },
    });
    const checkout = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: userCookie },
      payload: { shippingMethodId: homeMethodId, address, consentAccepted: true },
    });
    const orderId = checkout.json().order.id;
    const invoice = await app.inject({
      method: "GET",
      url: `/me/orders/${orderId}/invoice`,
      headers: { cookie: userCookie },
    });
    expect(invoice.statusCode).toBe(409);
  });
});
