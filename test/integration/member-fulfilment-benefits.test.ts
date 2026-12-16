import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resolveShippingOffers, memberShipping } =
  await import("../../src/services/shipping/shipping.service.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate, expireSubscription } =
  await import("../../src/services/membership/subscription.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The fourth entitlement surface: benefits that reach an order (M63 T63.5, #526).
 *
 * Free shipping is re-read on every quote, because it has not been committed
 * to anything until the order exists. Priority handling is written onto the
 * order once, because the order was PLACED under the benefit. The two are
 * mirror images and the difference is the point.
 */
describe("member fulfilment benefits (T63.5)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let planId: string;
  let memberId: string;
  let strangerId: string;

  async function offersFor(userId: string | null) {
    const { offers } = await resolveShippingOffers({
      countryCode: "GB",
      currency: { code: "EUR", minorUnit: 2 },
      lines: [
        {
          productId: "p1",
          quantity: 1,
          unitPriceMinor: 10_000,
          weightGrams: 500,
          lengthMm: 0,
          widthMm: 0,
          heightMm: 0,
          fragile: false,
          collectionIds: [],
          kind: "PHYSICAL" as const,
        },
      ],
      subtotalMinor: 10_000,
      ...(userId ? { userId } : {}),
    });
    return offers;
  }

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await bustEntitlements();

    await prisma.country.create({ data: { code: "GB", name: "United Kingdom", isEu: false } });
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await bustCurrencyCache();
    const zone = await prisma.shippingZone.create({
      data: { name: "United Kingdom", countryCodes: ["GB"] },
    });
    const method = await prisma.shippingMethod.create({
      data: { key: "standard", title: "Standard", deliveryType: "HOME_DELIVERY", rules: [] },
    });
    await prisma.shippingRate.create({
      data: { methodId: method.id, zoneId: zone.id, amountMinor: 800 },
    });

    const category = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "circle",
        name: "Inner circle",
        categoryId: category,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        entitlements: ["fulfilment.free_shipping", "fulfilment.priority_handling"],
      })
    ).plan.id;
    memberId = (await prisma.user.create({ data: { email: "m@example.test" } })).id;
    strangerId = (await prisma.user.create({ data: { email: "s@example.test" } })).id;
  });

  it("the plan may confer the new keys at all (AC 1, AC 2)", async () => {
    // A plan naming an undeclared key is refused at save, so the plan above
    // existing is itself the assertion that the registry declares them.
    const plan = await prisma.membershipPlan.findUniqueOrThrow({ where: { id: planId } });
    expect(plan.entitlements).toEqual(["fulfilment.free_shipping", "fulfilment.priority_handling"]);
  });

  it("an entitled member pays nothing for delivery, and is told why (AC 3)", async () => {
    await activate({ userId: memberId, planId, source: "GRANTED", grantReason: "fixture" });
    const [offer] = await offersFor(memberId);
    expect(offer?.amountMinor).toBe(0);
    // A free line the customer cannot explain is a support ticket, so the
    // reason travels with the offer and into the order's applied rules.
    expect(offer?.appliedRules).toContain("membership:free_shipping");
  });

  it("everybody else pays the ordinary fee", async () => {
    await activate({ userId: memberId, planId, source: "GRANTED", grantReason: "fixture" });
    expect((await offersFor(strangerId))[0]?.amountMinor).toBe(800);
    expect((await offersFor(null))[0]?.amountMinor).toBe(800);
  });

  it("🔴 a lapse BETWEEN quote and checkout is caught, because it is re-read (AC 4)", async () => {
    const { subscription } = await activate({
      userId: memberId,
      planId,
      source: "GRANTED",
      grantReason: "fixture",
    });
    expect((await offersFor(memberId))[0]?.amountMinor).toBe(0);

    // The window is exactly as long as somebody's checkout. A benefit captured
    // in a quote and honoured later is money given away by a stale read.
    await expireSubscription(subscription.id, memberId);
    expect((await offersFor(memberId))[0]?.amountMinor).toBe(800);
  });

  it("🔴 two free-shipping reasons cannot produce a negative line (AC 7)", async () => {
    // The risk the task names: free shipping arriving from two directions and
    // producing a negative line in production and in no test. It cannot,
    // because the benefit SETS the fee to zero and never subtracts.
    const alreadyFree = {
      available: true as const,
      amountMinor: 0,
      currency: { code: "EUR", minorUnit: 2 },
      reasons: [],
      approximate: false,
      rateUsedAt: null,
      appliedRules: ["zone:eu_free"],
    };
    const held = new Set(["fulfilment.free_shipping"]);
    const result = memberShipping(alreadyFree, held);
    expect(result.amountMinor).toBe(0);
    // And which reason wins is declared: the method's own. Telling a member
    // their €0 EU delivery is a membership benefit is a claim the shop did not
    // make, and one they would notice the day they let the membership lapse
    // and delivery stayed free.
    expect(result.appliedRules).toEqual(["zone:eu_free"]);
  });

  it("does not make an UNAVAILABLE method available", async () => {
    const refused = {
      available: false as const,
      amountMinor: 0,
      currency: { code: "EUR", minorUnit: 2 },
      reasons: [{ key: "shipping.unavailable" }],
      approximate: false,
      rateUsedAt: null,
      appliedRules: [],
    };
    // A member who cannot ship to their country cannot ship to their country
    // for free. The benefit is about price, never about eligibility.
    expect(memberShipping(refused, new Set(["fulfilment.free_shipping"]))).toEqual(refused);
  });

  it("🔴 priority handling is recorded on the ORDER, so a later lapse cannot change it (AC 5, AC 8)", async () => {
    const { subscription } = await activate({
      userId: memberId,
      planId,
      source: "GRANTED",
      grantReason: "fixture",
    });
    const order = await prisma.order.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        orderNumber: "T63-5-1",
        userId: memberId,
        email: "m@example.test",
        subtotalCents: 10_000,
        shippingCents: 0,
        vatCents: 0,
        totalCents: 10_000,
        netCents: 10_000,
        priorityHandling: true,
      },
    });
    await expireSubscription(subscription.id, memberId);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    // The order was placed under the benefit. A membership that lapses next
    // week does not un-place it — which is why this is a column and free
    // shipping is not.
    expect(after.priorityHandling).toBe(true);
  });

  it("what priority handling MEANS is a queue order, and nothing else", async () => {
    // An entitlement whose effect is undefined is the failure the registry's
    // header describes. This is the whole of the effect: the fulfilment queue
    // can order by it, which is what the index exists for.
    for (const [priority, email] of [
      [true, "one@example.test"],
      [false, "two@example.test"],
    ] as const) {
      await prisma.order.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          orderNumber: `T63-5-${email}`,
          email,
          subtotalCents: 1,
          shippingCents: 0,
          vatCents: 0,
          totalCents: 1,
          netCents: 1,
          priorityHandling: priority,
        },
      });
    }
    const queue = await prisma.order.findMany({
      orderBy: [{ priorityHandling: "desc" }, { createdAt: "asc" }],
      select: { email: true },
    });
    expect(queue[0]?.email).toBe("one@example.test");
  });
});
