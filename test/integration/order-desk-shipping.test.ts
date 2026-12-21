import { makeCoupon } from "../helpers/coupons.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { addTestShippingProvider, removeTestShippingProvider } =
  await import("../../src/services/shipping/carriers/registry.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

/**
 * M39 T39.1f — the rest of what makes a draft an order.
 *
 * Everything here is applied THROUGH the existing engines: the offers come from
 * the shipping resolver, the tax from the tax resolver, the discount from the
 * same coupon evaluator a cart uses. What is being tested is that changing one
 * of them re-derives all the others.
 */
describe("draft address, shipping and coupons (M39 T39.1f)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let customerId: string;
  let methodId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    removeTestShippingProvider("two");
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await bustCurrencyCache();
    await bustSaleRules();

    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
      },
    });
    await prisma.country.createMany({
      data: [
        { code: "IT", name: "Italy", isEu: true },
        { code: "US", name: "United States", isEu: false },
      ],
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: standard.id,
        taxZoneId: zone.id,
        name: "VAT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });

    const shipZone = await prisma.shippingZone.create({
      data: { name: "Everywhere", countryCodes: ["IT", "US"] },
    });
    const method = await prisma.shippingMethod.create({
      data: {
        key: "courier",
        title: "Courier",
        deliveryType: "HOME_DELIVERY",
        enabled: true,
        requiresAddress: true,
      },
    });
    await prisma.shippingRate.create({
      data: { zoneId: shipZone.id, methodId: method.id, amountMinor: 1500, currencyCode: "EUR" },
    });
    methodId = method.id;

    await bustCurrencyCache();
    await bustSaleRules();

    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const customer = await prisma.user.create({ data: { email: "buyer@x.com" } });
    customerId = customer.id;
  });

  const H = () => ({ cookie: adminCookie });

  /**
   * The headers a MUTATING desk call needs (M39 T39.1i): the admin cookie plus
   * the version the caller has read, as `If-Match`. Read from the row rather
   * than threaded through the test, so a test never accidentally asserts on a
   * version it invented.
   */
  const M = async (orderId: string) => ({
    ...H(),
    "if-match": String((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version),
  });
  const address = { address1: "Via Roma 1", city: "Rome", zip: "00100", countryCode: "IT" };
  let nextSlug = 0;

  async function makePiece(priceCents = 120000): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: priceCents, availability: "in_stock", reference: `REF-${slug}` },
      },
    });
    return entry.id;
  }

  async function openDraft(priceCents = 120000) {
    const entryId = await makePiece(priceCents);
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customerId, lines: [{ productEntryId: entryId }] },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order;
  }

  const setAddress = async (id: string, body: Record<string, unknown>) =>
    app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${id}/address`,
      headers: await M(id),
      payload: body,
    });
  const setShipping = async (id: string, body: Record<string, unknown>) =>
    app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${id}/shipping`,
      headers: await M(id),
      payload: body,
    });

  const placeOf = async (orderId: string): Promise<string | null> => {
    const row = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    const snapshot = row.taxSnapshot as { place?: { countryCode?: string } } | null;
    return snapshot?.place?.countryCode ?? null;
  };

  it("AC1 — a destination change re-resolves tax against the new destination", async () => {
    const draft = await openDraft(100000);
    // A draft with no address at all is quoted at the shop's own establishment,
    // exactly as a cart is.
    const atOrigin = await placeOf(draft.id);

    const eu = await setAddress(draft.id, { address });
    expect([eu.statusCode, eu.body]).toEqual([200, eu.body]);
    expect(await placeOf(draft.id)).toBe("IT");
    expect(eu.json().order.vatCents).toBeGreaterThan(0);

    // Move it out of the union and the place of supply follows — which is the
    // point of AC1: it is RE-RESOLVED, never carried over from the first
    // address the operator happened to type.
    const us = await setAddress(draft.id, {
      address: { address1: "5th Ave", city: "New York", zip: "10001", countryCode: "US" },
    });
    expect(us.statusCode).toBe(200);
    expect(await placeOf(draft.id)).toBe("US");

    // …and clearing it puts the order back where it started.
    const cleared = await setAddress(draft.id, { address: null });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().order.shipTo).toBeNull();
    expect(await placeOf(draft.id)).toBe(atOrigin);
  });

  it("AC2 — a method that is not offered is refused, and nothing is stored", async () => {
    const draft = await openDraft();
    await setAddress(draft.id, { address });

    const other = await prisma.shippingMethod.create({
      data: {
        key: "no-rate",
        title: "Unrated",
        deliveryType: "HOME_DELIVERY",
        enabled: true,
        requiresAddress: true,
      },
    });
    const refused = await setShipping(draft.id, { shippingMethodId: other.id });
    expect(refused.statusCode).toBe(400);

    const row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.shippingMethodId).toBeNull();
    expect(row.shippingCents).toBe(0);
  });

  it("chooses a courier, and the fee lands on the order", async () => {
    const draft = await openDraft(100000);
    await setAddress(draft.id, { address });
    const res = await setShipping(draft.id, { shippingMethodId: methodId });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const row = await prisma.order.findUniqueOrThrow({
      where: { id: draft.id },
      include: { lines: true },
    });
    expect(row.shippingMethodId).toBe(methodId);
    expect(row.shippingCents).toBe(1500);
    expect(row.totalCents).toBe(101500);
    expect(row.shippingMethodTitle).toBe("Courier");
    // The lines still carry their own money and still sum to the goods.
    const lineGross = row.lines.reduce((s, l) => s + (l.netCents ?? 0) + (l.taxCents ?? 0), 0);
    expect(lineGross).toBe(100000);
  });

  it("AC3 — a shop with shipping switched off refuses a draft that needs a courier", async () => {
    await prisma.contentType.update({
      where: { key: "product" },
      data: {
        config: {
          sale: { enabled: true, values: { tax_behavior: "INCLUSIVE", shipping_active: false } },
        },
      },
    });
    await bustSaleRules();

    const draft = await openDraft();
    await setAddress(draft.id, { address });
    const res = await setShipping(draft.id, { shippingMethodId: methodId });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toBeTruthy();
  });

  it("AC5 — a coupon at the desk takes off exactly what it takes off a cart", async () => {
    const draft = await openDraft(100000);
    await makeCoupon({
      data: {
        code: "TENOFF",
        isActive: true,
        rules: [{ type: "PERCENTAGE", config: { percent: 10 } }],
      },
    });

    const applied = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/coupons`,
      headers: await M(draft.id),
      payload: { code: "TENOFF" },
    });
    expect([applied.statusCode, applied.body]).toEqual([200, applied.body]);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.discountCents).toBe(10000);
    expect(row.totalCents).toBe(90000);
    expect(row.couponCode).toBe("TENOFF");

    // …and taking it off puts the money back.
    const removed = await app.inject({
      method: "DELETE",
      url: `/admin/orders/drafts/${draft.id}/coupons/TENOFF`,
      headers: await M(draft.id),
    });
    expect(removed.statusCode).toBe(200);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(after.discountCents).toBe(0);
    expect(after.totalCents).toBe(100000);
    expect(after.couponCode).toBeNull();
  });

  /** A carrier that turns one method into two services, the dearer listed second. */
  async function carrierMethod() {
    addTestShippingProvider({
      key: "two",
      quote: () =>
        Promise.resolve(
          [
            ["std", "Standard", 500],
            ["exp", "Express", 1200],
          ].map(([serviceKey, serviceName, amountMinor]) => ({
            serviceKey: serviceKey as string,
            serviceName: serviceName as string,
            amountMinor: amountMinor as number,
            currencyCode: "EUR",
            estimatedDays: 1,
          })),
        ),
      createShipment: () => Promise.reject(new Error("unused")),
      track: () => Promise.resolve([]),
      cancel: () => Promise.resolve(),
    });
    await prisma.shippingCarrier.create({
      data: { key: "acme", name: "ACME", providerKey: "two", enabled: true },
    });
    return prisma.shippingMethod.create({
      data: {
        key: "acme",
        title: "ACME",
        requiresAddress: true,
        rules: [{ type: "provider_quote", config: { carrierKey: "acme" } }],
      },
    });
  }

  it("🔴 F-140: a draft pays for the carrier service that was chosen", async () => {
    const method = await carrierMethod();
    const draft = await openDraft(100000);
    await setAddress(draft.id, { address });
    const unnamed = await setShipping(draft.id, { shippingMethodId: method.id });
    expect(unnamed.statusCode, unnamed.body).toBe(422);
    const chosen = await setShipping(draft.id, {
      shippingMethodId: method.id,
      shippingMethodKey: "acme:exp",
    });
    expect(chosen.json().order).toMatchObject({
      shippingCents: 1200,
      shippingMethodTitle: "ACME — Express",
    });
    // The next pass quotes the same service again, not the first one listed.
    const later = await setAddress(draft.id, { address: { ...address, city: "Ostia" } });
    expect(later.json().order.shippingCents).toBe(1200);
    const gone = await setShipping(draft.id, {
      shippingMethodId: method.id,
      shippingMethodKey: "acme:none",
    });
    expect(gone.statusCode).toBe(400);
  });

  it("🔴 F-140: the site charges the carrier service that was chosen", async () => {
    const method = await carrierMethod();
    await prisma.cart.create({
      data: {
        token: "tok-f140",
        userId: customerId,
        lines: { create: [{ productEntryId: await makePiece(), unitPriceCents: 120000 }] },
      },
    });
    const buy = (payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/checkout/",
        headers: { cookie: `access_token=${app.jwt.sign({ userId: customerId })}` },
        payload: {
          consentAccepted: true,
          address,
          shippingMethodId: method.id,
          ...payload,
        },
      });
    const unnamed = await buy({});
    expect(unnamed.statusCode, unnamed.body).toBe(422);
    const { offers } = (await app.inject({ url: "/shipping/offers?country=IT" })).json();
    const express = offers.find((offer: { amountMinor: number }) => offer.amountMinor === 1200);
    const res = await buy({ shippingMethodKey: express.methodKey });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().order).toMatchObject({ shippingCents: 1200 });
  });

  it("🔴 F-136: a free delivery code makes a draft's delivery free", async () => {
    const draft = await openDraft(100000);
    await setAddress(draft.id, { address });
    const chosen = await setShipping(draft.id, { shippingMethodId: methodId });
    expect(chosen.json().order.shippingCents).toBe(1500);
    await makeCoupon({
      data: { code: "SHIPFREE", isActive: true, rules: [{ type: "FREE_SHIPPING", config: {} }] },
    });
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/coupons`,
      headers: await M(draft.id),
      payload: { code: "SHIPFREE" },
    });
    expect(res.json().order).toMatchObject({ shippingCents: 0, totalCents: 100000 });
  });

  it("AC6 — more codes than the shop allows is refused", async () => {
    const draft = await openDraft(100000);
    for (const code of ["ONE", "TWO"]) {
      await makeCoupon({
        data: {
          code,
          isActive: true,
          rules: [{ type: "PERCENTAGE", config: { percent: 5 } }],
        },
      });
    }
    const first = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/coupons`,
      headers: await M(draft.id),
      payload: { code: "ONE" },
    });
    expect(first.statusCode).toBe(200);

    // `coupons_max_per_cart` defaults to 1.
    const second = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/coupons`,
      headers: await M(draft.id),
      payload: { code: "TWO" },
    });
    expect(second.statusCode).toBe(422);
  });

  it("AC7 — an all-digital draft needs no method, no address and no fee", async () => {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const file = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "guide",
        slug: `guide-${(nextSlug += 1)}`,
        status: "PUBLISHED",
        data: { price_cents: 5000, product_kind: "DIGITAL", availability: "in_stock" },
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customerId, lines: [{ productEntryId: file.id }] },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: res.json().order.id } });
    expect(row.shippingCents).toBe(0);
    expect(row.shipTo).toBeNull();
    expect(row.totalCents).toBe(5000);

    // 🔴 #102: nothing here is delivered, so nothing looked the method up. One that
    // does not exist, or is switched off, was stored and could be finalised with.
    const off = await prisma.shippingMethod.create({
      data: { key: "off", title: "Off", deliveryType: "HOME_DELIVERY", enabled: false },
    });
    for (const shippingMethodId of ["no-such-method", off.id]) {
      const refused = await setShipping(row.id, { shippingMethodId });
      expect([refused.statusCode, refused.json().error.key], shippingMethodId).toEqual([
        400,
        "checkout.shipping_option_invalid",
      ]);
    }
    const after = await prisma.order.findUniqueOrThrow({ where: { id: row.id } });
    expect(after).toMatchObject({ shippingMethodId: null, version: row.version });
  });

  it("AC4 — a selected slot is not booked until finalisation", async () => {
    const draft = await openDraft();
    await setAddress(draft.id, { address });
    await setShipping(draft.id, { shippingMethodId: methodId });

    // No booking row exists for a draft that has merely chosen.
    const bookings = await prisma.slotBooking.count({ where: { orderId: draft.id } });
    expect(bookings).toBe(0);
  });
});
