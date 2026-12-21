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
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate, expireSubscription, transition } =
  await import("../../src/services/membership/subscription.service.js");
const { revokeMembership } = await import("../../src/services/membership/grant.service.js");
const { trialEligibility, trialUptake } =
  await import("../../src/services/membership/trial.service.js");
const { resolveEntitlements } =
  await import("../../src/services/membership/entitlement.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { AppError } = await import("../../src/utils/app-error.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Trials, as a rule rather than a model (M63 T63.4, #518, D63.4).
 *
 * The thing under test is not a price — a trial IS the plan at a promotional
 * price, and the price lives on the plan's product entry with every other
 * price. What is tested here is the eligibility rule and the record behind it,
 * because that is what the milestone adds.
 */
describe("membership trials (T63.4)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let trialPlanId: string;
  let plainPlanId: string;
  let userId: string;
  let otherId: string;

  async function refusal(fn: () => Promise<unknown>): Promise<string | undefined> {
    try {
      await fn();
      return undefined;
    } catch (error) {
      return error instanceof AppError ? error.messageKey : `unexpected: ${String(error)}`;
    }
  }

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await bustEntitlements();

    const a = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const b = (await createPlanCategory(actor, { key: "extra", name: "Extra" })).category.id;
    trialPlanId = (
      await createPlan(actor, {
        key: "circle",
        name: "Inner circle",
        categoryId: a,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        entitlements: ["content.read"],
        trialOffered: true,
      })
    ).plan.id;
    plainPlanId = (
      await createPlan(actor, {
        key: "basic",
        name: "Basic",
        categoryId: b,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        entitlements: ["content.read"],
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "a@example.test" } })).id;
    otherId = (await prisma.user.create({ data: { email: "b@example.test" } })).id;
  });

  it("no price column was added to Subscription (AC 1)", async () => {
    // D63.4 and F4: a membership that cost something must not cost it in two
    // places. The trial is a promotional price on the plan's PRODUCT, so there
    // is nothing about money on the subscription — asserted against the real
    // columns rather than against a type, because a migration is what would
    // add one.
    const columns: { column_name: string }[] = await prisma.$queryRawUnsafe(
      `select column_name from information_schema.columns where table_name = 'subscriptions'`,
    );
    const moneyish = columns
      .map((c) => c.column_name)
      .filter((name) => /price|amount|minor|cents|currency|discount/.test(name));
    expect(moneyish).toEqual([]);
  });

  it("reports eligibility before anybody buys", async () => {
    expect(await trialEligibility(userId, trialPlanId)).toEqual({ offered: true, eligible: true });
    // A plan that offers no trial is not "ineligible" — it has nothing to offer.
    expect(await trialEligibility(userId, plainPlanId)).toEqual({
      offered: false,
      eligible: false,
    });
  });

  it("records the trial against the account that took it (AC 3a)", async () => {
    const { subscription } = await activate({ userId, planId: trialPlanId, source: "PURCHASED" });
    const row = await prisma.membershipTrial.findUniqueOrThrow({
      where: { userId_planId: { userId, planId: trialPlanId } },
    });
    expect(row.subscriptionId).toBe(subscription.id);
    // The whole point of recording when nothing beyond AC 2 is refused: the
    // question "how many people opened a second account" becomes a count.
    expect(await trialUptake(trialPlanId)).toEqual({ trials: 1 });
  });

  it("🔴 F-152: a second purchase is an ordinary purchase; CANCELLING does not restore the trial (AC 2)", async () => {
    const first = await activate({ userId, planId: trialPlanId, source: "PURCHASED" });
    await transition(first.subscription.id, "CANCELLED", { cancelledAt: new Date() });
    const taken = (await trialEligibility(userId, trialPlanId)).takenAt;

    // The defect AC 2 exists for is repeat ELIGIBILITY, and it is still closed:
    // the second purchase is not a trial. What changed (F-152) is that it is not
    // REFUSED either — it arrives after the money, where a 409 strands a payment.
    const second = await activate({ userId, planId: trialPlanId, source: "PURCHASED" });
    expect(second.subscription.status).toBe("ACTIVE");
    expect(await trialEligibility(userId, trialPlanId)).toMatchObject({
      offered: true,
      eligible: false,
      takenAt: taken,
    });
    // One trial, recorded the first time, still pointing at the first membership.
    expect(await trialUptake(trialPlanId)).toEqual({ trials: 1 });
    const row = await prisma.membershipTrial.findUniqueOrThrow({
      where: { userId_planId: { userId, planId: trialPlanId } },
    });
    expect(row.subscriptionId).toBe(first.subscription.id);
  });

  it("🔴 F-152: EXPIRING does not restore it either, and buying again still works", async () => {
    const { subscription } = await activate({ userId, planId: trialPlanId, source: "PURCHASED" });
    await expireSubscription(subscription.id, userId);
    const again = await activate({ userId, planId: trialPlanId, source: "PURCHASED" });
    expect(again.subscription.status).toBe("ACTIVE");
    expect(await trialEligibility(userId, trialPlanId)).toMatchObject({ eligible: false });
    expect(await trialUptake(trialPlanId)).toEqual({ trials: 1 });
  });

  it("a revoked trial is still a trial that was taken", async () => {
    const { subscription } = await activate({ userId, planId: trialPlanId, source: "PURCHASED" });
    await revokeMembership(actor, subscription.id, "Chargeback");
    // `SetNull` on the subscription, so the trial row survives the revoke — the
    // trial happened whether or not the subscription still exists, and
    // forgetting that is the repeat-eligibility hole one door along.
    const row = await prisma.membershipTrial.findUniqueOrThrow({
      where: { userId_planId: { userId, planId: trialPlanId } },
    });
    expect(row.takenAt).toBeInstanceOf(Date);
    expect(await trialEligibility(userId, trialPlanId)).toMatchObject({ eligible: false });
  });

  it("🔒 is keyed on the ACCOUNT and nothing broader (D63.4a)", async () => {
    await activate({ userId, planId: trialPlanId, source: "PURCHASED" });
    // A second account gets a second trial, and that is the accepted trade:
    // the cost of the abuse is one trial period, and the cost of a wrong
    // refusal is a real customer who cannot find out why. Asserted so the
    // decision is visible rather than assumed — if this ever fails, somebody
    // widened the key and owes the reasoning.
    expect(await trialEligibility(otherId, trialPlanId)).toEqual({ offered: true, eligible: true });
    const { subscription } = await activate({
      userId: otherId,
      planId: trialPlanId,
      source: "PURCHASED",
    });
    expect(subscription.status).toBe("ACTIVE");
    expect(await trialUptake(trialPlanId)).toEqual({ trials: 2 });
  });

  it("an operator's GRANT is not a trial", async () => {
    // A granted membership is not somebody taking an offer, and burning their
    // one trial on a goodwill grant would be a refusal they could not explain.
    await activate({
      userId,
      planId: trialPlanId,
      source: "GRANTED",
      grantReason: "Launch partner",
    });
    expect(await prisma.membershipTrial.count()).toBe(0);
    expect(await trialEligibility(userId, trialPlanId)).toEqual({ offered: true, eligible: true });
  });

  it("a plan with no trial records nothing", async () => {
    await activate({ userId, planId: plainPlanId, source: "PURCHASED" });
    expect(await prisma.membershipTrial.count()).toBe(0);
  });

  it("the entitlement does not gap when the trial term rolls into the ordinary one (AC 4)", async () => {
    // There is no trial-specific term: the subscription is the plan's ordinary
    // one and the promotional price applied to the first charge. So "the
    // trial ends" is not an event in this system at all — which is the whole
    // of D63.4 and the reason there is no branch to gap.
    const { subscription } = await activate({ userId, planId: trialPlanId, source: "PURCHASED" });
    const held = await resolveEntitlements(userId);
    expect(held.keys.has("content.read")).toBe(true);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.status).toBe("ACTIVE");
    expect(row.endsAt).not.toBeNull();
    // The ordinary lapse path applies with no trial-specific branch (AC 5):
    // the sweep sees an ordinary subscription because that is what it is.
    expect(await prisma.membershipTrial.count()).toBe(1);
  });
});
