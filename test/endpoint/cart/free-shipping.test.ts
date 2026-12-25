import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeCoupon } from "../../helpers/coupons.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, guestCartWith, setSetting, ADDRESS } = await import("../checkout/_fixtures.js");
const { setFeature, setSaleRule } = await import("./_fixtures.js");

interface Offer {
  methodId: string;
  amountMinor: number;
  appliedRules: string[];
  freeShipping?: { thresholdMinor: number; remainingMinor: number };
}

/**
 * Free shipping on the basket's quote: how far it is from a method's "free over
 * X" (`freeShipping` on the offer), a code that pays the delivery, and the
 * shop's basis for the threshold (before or after the codes' discount), which
 * the quote and checkout read alike.
 */
describe("GET /cart/shipping-quote — free shipping, and how far from it", () => {
  let app: FastifyInstance;
  let expressId: string;
  let ip = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    expressId = (await seedShop()).homeMethodId;
    await setFeature("coupons", true);
    await setSetting("checkout_guest_enabled", true);
    await prisma.shippingMethod.update({
      where: { id: expressId },
      data: {
        rules: [
          { type: "per_item", config: { amountMinor: 500 } },
          { type: "free_over_threshold", config: { thresholdMinor: 20_000 } },
        ],
      },
    });
  });

  const express = async (cookie: string) => {
    const res = await app.inject({
      method: "GET",
      url: "/cart/shipping-quote?country=IT",
      headers: { cookie },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    return (res.json() as { offers: Offer[] }).offers.find((o) => o.methodId === expressId)!;
  };
  const applyCode = (cookie: string, code: string) =>
    app.inject({ method: "POST", url: "/cart/coupon", headers: { cookie }, payload: { code } });
  const checkout = (cookie: string) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: `198.51.100.${++ip}`,
      payload: {
        shippingMethodId: expressId,
        address: ADDRESS,
        email: "buyer@example.com",
        consentAccepted: true,
      },
    });

  it("S1 200 — 🔴 below the threshold: charged, and 100.00 short of it", async () => {
    const { cookie } = await guestCartWith(app, "bag", 10_000);
    expect(await express(cookie)).toMatchObject({
      amountMinor: 500,
      freeShipping: { thresholdMinor: 20_000, remainingMinor: 10_000 },
    });
  });

  it("S2 200 — over it: free, nothing remaining", async () => {
    const { cookie } = await guestCartWith(app, "bag", 25_000);
    expect(await express(cookie)).toMatchObject({
      amountMinor: 0,
      freeShipping: { thresholdMinor: 20_000, remainingMinor: 0 },
    });
  });

  it("S3 200 — 🔴 a 10% code on 210.00: free before the discount (the default); after it, 189.00 is charged at the quote and at checkout", async () => {
    await makeCoupon({
      data: { code: "TEN", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    const { cookie } = await guestCartWith(app, "bag", 21_000);
    expect((await applyCode(cookie, "TEN")).statusCode).toBe(200);
    expect(await express(cookie)).toMatchObject({
      amountMinor: 0,
      freeShipping: { thresholdMinor: 20_000, remainingMinor: 0 },
    });

    await setSaleRule({ shipping_free_threshold_basis: "after_discount" });
    expect(await express(cookie)).toMatchObject({
      amountMinor: 500,
      freeShipping: { thresholdMinor: 20_000, remainingMinor: 1_100 },
    });
    const placed = await checkout(cookie);
    expect(placed.statusCode, placed.body).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: placed.json().order.id },
    });
    expect(order.shippingCents).toBe(500);
  });

  it("S4 201 — the default basis at checkout: a discounted 189.00 still ships free", async () => {
    await makeCoupon({
      data: { code: "TEN", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    const { cookie } = await guestCartWith(app, "bag", 21_000);
    expect((await applyCode(cookie, "TEN")).statusCode).toBe(200);
    const placed = await checkout(cookie);
    expect(placed.statusCode, placed.body).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: placed.json().order.id },
    });
    expect(order.shippingCents).toBe(0);
  });

  it("S5 200 — 🔴 a code that pays the delivery: the quote says nothing, as checkout charges, and why", async () => {
    await makeCoupon({
      data: { code: "SHIPFREE", rules: [{ type: "FREE_SHIPPING", config: {} }] },
    });
    const { cookie } = await guestCartWith(app, "bag", 5_000);
    expect((await express(cookie)).amountMinor).toBe(500);
    expect((await applyCode(cookie, "SHIPFREE")).statusCode).toBe(200);
    const offer = await express(cookie);
    expect(offer.amountMinor).toBe(0);
    expect(offer.appliedRules).toContain("coupon:free_shipping");
  });

  it("S6 200 — a method with no threshold carries no freeShipping, nor do the public offers", async () => {
    const { cookie } = await guestCartWith(app, "bag", 10_000);
    const offers = await app.inject({ method: "GET", url: "/shipping/offers?country=IT" });
    expect(offers.statusCode, offers.body).toBe(200);
    for (const offer of (offers.json() as { offers: Offer[] }).offers) {
      expect(offer).not.toHaveProperty("freeShipping");
    }

    await prisma.shippingMethod.update({
      where: { id: expressId },
      data: { rules: [{ type: "per_item", config: { amountMinor: 500 } }] },
    });
    expect(await express(cookie)).not.toHaveProperty("freeShipping");
  });
});
