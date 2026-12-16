import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The member-price chain, end to end (M63 T63.1, #521).
 *
 * Four links, none of which knows about the others:
 *
 *   MembershipPlan.customerGroupId
 *     → UserCustomerGroup            (written by `activate`, removed on expiry)
 *       → PriceList.groupId          (`resolvePriceListId`)
 *         → EntryPrice.priceListId   (`resolvePricesFor`)
 *
 * Every link has its own tests. Nobody had asserted the CHAIN, and a capability
 * that works because four mechanisms happen to line up is one refactor away
 * from not working with nothing failing. So this file reads the price the way a
 * product page does — `buildPriceContext({ userId })` — and never calls
 * `resolveCustomerGroup` or `resolvePriceListId` directly. Calling the resolver
 * would assert the link and not the chain, which is the gap.
 */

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
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { buildPriceContext, resolvePriceFor } =
  await import("../../src/services/catalog/price.service.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate, enterGrace, expireSubscription } =
  await import("../../src/services/membership/subscription.service.js");
const { revokeMembership } = await import("../../src/services/membership/grant.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const ORDINARY = 120_000;
const MEMBER = 90_000;

describe("member-only pricing, through the public price path (T63.1)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let entryId: string;
  let planId: string;
  let memberId: string;
  let strangerId: string;

  /** What a product page asks: a context for this reader, then this entry's price. */
  async function priceFor(userId: string | null): Promise<number | null> {
    const ctx = await buildPriceContext({ typeKey: "product", ...(userId ? { userId } : {}) });
    const price = await resolvePriceFor({ id: entryId, data: {}, typeKey: "product" }, ctx);
    return price?.amountMinor ?? null;
  }

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await bustSaleRules();
    await bustCurrencyCache();
    await bustEntitlements();

    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });

    const type = await prisma.contentType.create({
      data: {
        key: "product",
        name: "Products",
        kind: "COLLECTION",
        isRoutable: true,
        config: { sale: { enabled: true, values: {} } },
      },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Bag",
        slug: "bag",
        urlEncode: "bag",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });
    entryId = entry.id;

    // Link 4 — the entry's ordinary price, on no list.
    await prisma.entryPrice.create({
      data: { entryId, currencyCode: "EUR", amountMinor: ORDINARY },
    });

    // Links 2 and 3 — the group, and the list that prices for it.
    const group = await prisma.customerGroup.create({
      data: { key: "members", name: "Members", sortOrder: 10 },
    });
    const list = await prisma.priceList.create({
      data: { key: "member-eur", name: "Member EUR", currencyCode: "EUR", groupId: group.id },
    });
    await prisma.entryPrice.create({
      data: { entryId, currencyCode: "EUR", priceListId: list.id, amountMinor: MEMBER },
    });

    // Link 1 — the plan that confers the group.
    const category = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "circle",
        name: "Inner circle",
        categoryId: category,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        customerGroupId: group.id,
        entitlements: ["content.read"],
      })
    ).plan.id;

    memberId = (await prisma.user.create({ data: { email: "member@example.test" } })).id;
    strangerId = (await prisma.user.create({ data: { email: "stranger@example.test" } })).id;
  });

  it("an active subscriber is priced from the plan's list (AC 1)", async () => {
    await activate({ userId: memberId, planId, source: "GRANTED", grantReason: "T63.1 fixture" });
    expect(await priceFor(memberId)).toBe(MEMBER);
  });

  it("a non-subscriber is priced ordinarily — the half that makes the first mean something (AC 2)", async () => {
    await activate({ userId: memberId, planId, source: "GRANTED", grantReason: "T63.1 fixture" });
    // Asserted in the same state of the world as AC 1: a member price that
    // everybody sees is not a member price, and testing the two halves in
    // different fixtures is how that goes unnoticed.
    expect(await priceFor(strangerId)).toBe(ORDINARY);
    expect(await priceFor(null)).toBe(ORDINARY);
  });

  it("🔴 the member price stops when the membership does (AC 3)", async () => {
    const { subscription } = await activate({
      userId: memberId,
      planId,
      source: "GRANTED",
      grantReason: "T63.1 fixture",
    });
    expect(await priceFor(memberId)).toBe(MEMBER);

    // The risk the breakdown named: nothing in the SCHEMA forces the
    // customer-group row to end with the subscription, and a member price that
    // outlives the membership is a money defect that looks like a feature.
    // `expireSubscription` → `releasePlanCustomerGroup` is what closes it, and
    // this is the assertion that keeps it closed.
    expect(await expireSubscription(subscription.id, memberId)).toBe(true);
    expect(await priceFor(memberId)).toBe(ORDINARY);
  });

  it("an operator's revoke stops it too — the second exit, not just the timer (AC 3)", async () => {
    const { subscription } = await activate({
      userId: memberId,
      planId,
      source: "GRANTED",
      grantReason: "T63.1 fixture",
    });
    expect(await priceFor(memberId)).toBe(MEMBER);

    // Three ways out of ACTIVE exist — the lifecycle sweep, an operator's
    // revoke, and an order ending the subscription it paid for — and all three
    // release the group today. Two are asserted here; the third
    // (`endSubscriptionsForOrder`) has its own tests. What none of them has is
    // a guard that a FOURTH exit would have to satisfy, which is filed rather
    // than built: a structural rule over "every terminal transition" needs a
    // shape the service does not have yet.
    await revokeMembership(actor, subscription.id, "Chargeback");
    expect(await priceFor(memberId)).toBe(ORDINARY);
  });

  it("a member in GRACE keeps the price — declared, not inherited (AC 4)", async () => {
    const { subscription } = await activate({
      userId: memberId,
      planId,
      source: "GRANTED",
      grantReason: "T63.1 fixture",
    });
    // After the term ends, which the schema enforces (`subscriptions_grace_after_end_check`):
    // a grace window that closed before the subscription did would be a period
    // that never existed.
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    const graceEndsAt = new Date(row.endsAt!.getTime() + 7 * 24 * 3600 * 1000);
    expect(await enterGrace(subscription.id, memberId, graceEndsAt)).toBe(true);

    // D48.2: a lapsing member keeps what they could already reach. A price is
    // such a thing — a renewal offer shown at the price they are about to lose
    // is the point of a grace period — and the mechanism agrees by
    // construction: grace leaves the subscription ACTIVE with an end date, so
    // the customer-group row is untouched. Asserted here rather than left as
    // whatever the code happens to do, because the opposite is defensible and
    // the difference is money.
    expect(await priceFor(memberId)).toBe(MEMBER);
  });

  it("the group is resolved from the session and never asserted by the caller", async () => {
    // 🔒 M29 T29.10 AC10, re-asserted from this end: the whole chain hangs off
    // `userId`, so a client that could name a group could name the member one.
    await activate({ userId: memberId, planId, source: "GRANTED", grantReason: "T63.1 fixture" });
    const ctx = await buildPriceContext({ typeKey: "product", userId: strangerId });
    expect(ctx.group?.key).not.toBe("members");
    expect(ctx.priceListId).toBeUndefined();
  });
});
