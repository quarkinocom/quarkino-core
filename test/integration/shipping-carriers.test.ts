import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { resolveShippingOffers } = await import("../../src/services/shipping/shipping.service.js");
const {
  createShipmentForOrder,
  fetchTrackingForOrder,
  resolveCarrier,
  createCarrierAdmin,
  getCarrierForAdmin,
  deleteCarrierAdmin,
} = await import("../../src/services/shipping/carrier.service.js");
const { listShipmentsForOrder, findCarrierByKey } =
  await import("../../src/repositories/shipping/carrier.repository.js");
const { addTestShippingProvider, removeTestShippingProvider } =
  await import("../../src/services/shipping/carriers/registry.js");
import type { ShippingProvider } from "../../src/services/shipping/carriers/types.js";

/**
 * Carrier provider seam, shipments & tracking (M29 T29.23). A FAKE provider is
 * registered in the test — there is no real provider in `src/` on purpose — and
 * it proves the seam end to end: quotes surface as offers, shipments are created
 * idempotently, tracking is pulled, credentials never leak, and a deleted carrier
 * leaves its shipments readable.
 */

const twoQuoteProvider: ShippingProvider = {
  key: "fake",
  quote: () =>
    Promise.resolve([
      {
        serviceKey: "std",
        serviceName: "Standard",
        amountMinor: 500,
        currencyCode: "EUR",
        estimatedDays: 3,
      },
      {
        serviceKey: "exp",
        serviceName: "Express",
        amountMinor: 1200,
        currencyCode: "EUR",
        estimatedDays: 1,
      },
    ]),
  createShipment: (_c, req) =>
    Promise.resolve({
      trackingCode: req.trackingCode ?? "FAKE123",
      trackingUrl: "https://track/FAKE123",
      labelUrl: null,
      costMinor: 500,
      currencyCode: "EUR",
      status: "in_transit",
    }),
  track: () =>
    Promise.resolve([
      { status: "in_transit", description: "Departed", location: "Milan", occurredAt: new Date() },
    ]),
  cancel: () => Promise.resolve(),
};

const throwingProvider: ShippingProvider = {
  key: "fakethrow",
  quote: () => Promise.resolve([]),
  createShipment: () =>
    Promise.resolve({
      trackingCode: "X",
      trackingUrl: null,
      labelUrl: null,
      costMinor: null,
      currencyCode: null,
      status: "in_transit",
    }),
  track: () => Promise.reject(new Error("carrier API down")),
  cancel: () => Promise.resolve(),
};

describe("carrier seam (T29.23)", () => {
  let app: FastifyInstance;
  let seq = 0;

  beforeAll(async () => {
    process.env.SHIPPING_WEBHOOK_SECRET = "test-webhook-secret";
    addTestShippingProvider(twoQuoteProvider);
    addTestShippingProvider(throwingProvider);
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    removeTestShippingProvider("fake");
    removeTestShippingProvider("fakethrow");
    await app.close();
    delete process.env.SHIPPING_WEBHOOK_SECRET;
  });

  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    vi.clearAllMocks();
  });

  async function makeOrder(lineCount: number) {
    seq += 1;
    return prisma.order.create({
      data: {
        orderNumber: `T-${seq}-${Date.now()}`,
        email: "buyer@x.com",
        subtotalCents: 1000 * lineCount,
        discountCents: 0,
        shippingCents: 0,
        totalCents: 1000 * lineCount,
        netCents: 1000 * lineCount,
        vatCents: 0,
        shipTo: {
          firstName: "A",
          lastName: "B",
          address1: "Via Roma 1",
          city: "Milan",
          zip: "20121",
          countryCode: "IT",
        },
        lines: {
          create: Array.from({ length: lineCount }, (_, i) => ({
            title: `Item ${i}`,
            unitPriceCents: 1000,
            kind: "PHYSICAL",
          })),
        },
      },
      include: { lines: true },
    });
  }

  describe("offers from a carrier (AC2/AC3)", () => {
    async function methodWithCarrier(carrierKey: string) {
      const zone = await prisma.shippingZone.create({
        data: { name: "Italy", countryCodes: ["IT"], regionCodes: [], postcodePatterns: [] },
      });
      void zone;
      return prisma.shippingMethod.create({
        data: {
          key: `carrier-method-${++seq}`,
          title: "Carrier",
          requiresAddress: true,
          chargesRate: true,
          rules: [{ type: "provider_quote", config: { carrierKey } }],
        },
      });
    }

    it("AC3 — a fake provider's two quotes surface as two offers", async () => {
      await prisma.shippingCarrier.create({
        data: { key: "acme", name: "ACME", providerKey: "fake", enabled: true },
      });
      const method = await methodWithCarrier("acme");
      const { offers } = await resolveShippingOffers({ countryCode: "IT" });
      const mine = offers.filter((o) => o.methodId === method.id);
      expect(mine).toHaveLength(2);
      expect(mine.map((o) => o.amountMinor).sort((a, b) => a - b)).toEqual([500, 1200]);
      expect(mine.map((o) => o.methodKey)).toEqual([`${method.key}:std`, `${method.key}:exp`]);
    });

    it("🔴 F-143: one method's limit shortens its own services and hides no other method", async () => {
      await prisma.shippingCarrier.create({
        data: { key: "acme", name: "ACME", providerKey: "fake", enabled: true },
      });
      const [limited, free] = [await methodWithCarrier("acme"), await methodWithCarrier("acme")];
      await prisma.shippingMethod.update({ where: { id: limited.id }, data: { maxOffers: 1 } });
      const { offers } = await resolveShippingOffers({ countryCode: "IT" });
      const of = (id: string) => offers.filter((offer) => offer.methodId === id).length;
      expect([of(limited.id), of(free.id)]).toEqual([1, 2]);
    });

    it("AC2 — a provider_quote method with no enabled carrier is not offered, no crash", async () => {
      const method = await methodWithCarrier("missing");
      const { offers } = await resolveShippingOffers({ countryCode: "IT" });
      expect(offers.some((o) => o.methodId === method.id)).toBe(false);
    });
  });

  describe("shipments (AC4/AC5)", () => {
    it("AC4 — creating a shipment twice with one dedupe key makes exactly one", async () => {
      const order = await makeOrder(2);
      const input = {
        orderId: order.id,
        carrierKey: "manual",
        trackingCode: "TRK1",
        lineIds: order.lines.map((l) => l.id),
        to: {
          name: "A B",
          address1: "Via Roma 1",
          city: "Milan",
          postcode: "20121",
          countryCode: "IT",
        },
        dedupeKey: `${order.id}:hand_to_courier`,
      };
      const a = await createShipmentForOrder(input);
      const b = await createShipmentForOrder(input);
      expect(a.id).toBe(b.id);
      expect(await prisma.shipment.count({ where: { orderId: order.id } })).toBe(1);
    });

    it("AC5 — a partial shipment (2 of 3 lines) is representable; the third stays unshipped", async () => {
      const order = await makeOrder(3);
      const shipped = order.lines.slice(0, 2).map((l) => l.id);
      const shipment = await createShipmentForOrder({
        orderId: order.id,
        carrierKey: "manual",
        trackingCode: "TRK2",
        lineIds: shipped,
        to: { name: null, address1: null, city: null, postcode: null, countryCode: "IT" },
        dedupeKey: `${order.id}:s1`,
      });
      expect(shipment.items).toHaveLength(2);
      const shippedLineIds = new Set(shipment.items.map((i) => i.orderLineId));
      const unshipped = order.lines.filter((l) => !shippedLineIds.has(l.id));
      expect(unshipped).toHaveLength(1);
    });
  });

  describe("tracking (AC6)", () => {
    it("pulls and records tracking events from the carrier", async () => {
      await prisma.shippingCarrier.create({
        data: { key: "acme", name: "ACME", providerKey: "fake", enabled: true },
      });
      const order = await makeOrder(1);
      await createShipmentForOrder({
        orderId: order.id,
        carrierKey: "acme",
        trackingCode: "FAKE123",
        lineIds: order.lines.map((l) => l.id),
        to: { name: null, address1: null, city: null, postcode: null, countryCode: "IT" },
        dedupeKey: `${order.id}:s`,
      });
      const recorded = await fetchTrackingForOrder(order.id);
      expect(recorded).toBe(1);
      const [shipment] = await listShipmentsForOrder(order.id);
      expect(shipment?.events[0]?.status).toBe("in_transit");
    });

    it("AC6 — a throwing carrier is swallowed, never propagated (post-phase contract)", async () => {
      await prisma.shippingCarrier.create({
        data: { key: "boom", name: "Boom", providerKey: "fakethrow", enabled: true },
      });
      const order = await makeOrder(1);
      await createShipmentForOrder({
        orderId: order.id,
        carrierKey: "boom",
        trackingCode: "X",
        lineIds: order.lines.map((l) => l.id),
        to: { name: null, address1: null, city: null, postcode: null, countryCode: "IT" },
        dedupeKey: `${order.id}:s`,
      });
      await expect(fetchTrackingForOrder(order.id)).resolves.toBe(0);
    });
  });

  describe("credentials & deletion (AC7/AC9)", () => {
    it("AC7 — credentials are encrypted at rest and never returned", async () => {
      const dto = await createCarrierAdmin({
        key: "sendit",
        name: "SendIt",
        providerKey: "fake",
        credentials: { apiKey: "super-secret-token" },
      });
      expect(dto.credentialFields).toEqual(["apiKey"]);
      expect(JSON.stringify(dto)).not.toContain("super-secret-token");

      // Stored blob is the secret-box ciphertext, not the plaintext.
      const row = await findCarrierByKey("sendit");
      const stored = (row?.credentials as Record<string, string>).apiKey;
      expect(stored).not.toContain("super-secret-token");
      expect(stored?.startsWith("v1:")).toBe(true);

      // The read DTO never carries the value, and resolution decrypts it back.
      const read = await getCarrierForAdmin(dto.id);
      expect(JSON.stringify(read)).not.toContain("super-secret-token");
      const resolved = await resolveCarrier("sendit");
      expect(resolved?.credentials.apiKey).toBe("super-secret-token");
    });

    it("AC9 — deleting a carrier leaves its shipments intact and readable", async () => {
      const carrier = await prisma.shippingCarrier.create({
        data: { key: "gone", name: "Gone", providerKey: "fake", enabled: true },
      });
      const order = await makeOrder(1);
      await createShipmentForOrder({
        orderId: order.id,
        carrierKey: "gone",
        trackingCode: "T",
        lineIds: order.lines.map((l) => l.id),
        to: { name: null, address1: null, city: null, postcode: null, countryCode: "IT" },
        dedupeKey: `${order.id}:s`,
      });
      await deleteCarrierAdmin(carrier.id);
      const [shipment] = await listShipmentsForOrder(order.id);
      expect(shipment).toBeTruthy();
      expect(shipment?.carrierId).toBeNull(); // FK set null
      expect(shipment?.carrierKey).toBe("gone"); // snapshot survives
    });
  });

  describe("tracking webhook (AC8)", () => {
    const body = JSON.stringify({ event: "delivered" });
    const sign = (raw: string) =>
      createHmac("sha256", "test-webhook-secret").update(raw).digest("hex");

    it("accepts a correctly-signed callback and rejects a bad signature — never touching an order first", async () => {
      const ok = await app.inject({
        method: "POST",
        url: "/webhooks/carrier/fake",
        headers: { "content-type": "application/json", "x-signature": sign(body) },
        payload: body,
      });
      expect(ok.statusCode).toBe(202);

      const bad = await app.inject({
        method: "POST",
        url: "/webhooks/carrier/fake",
        headers: { "content-type": "application/json", "x-signature": "deadbeef" },
        payload: body,
      });
      expect(bad.statusCode).toBe(401);

      const unknown = await app.inject({
        method: "POST",
        url: "/webhooks/carrier/nope",
        headers: { "content-type": "application/json", "x-signature": sign(body) },
        payload: body,
      });
      expect(unknown.statusCode).toBe(404);
    });
  });
});
