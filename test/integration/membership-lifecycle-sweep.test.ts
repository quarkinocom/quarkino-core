import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const {
  activate,
  enterGrace,
  expireSubscription,
  sweepSubscriptionLifecycle,
  DEFAULT_GRACE_DAYS,
  GRACE_DAYS_SETTING_KEY,
} = await import("../../src/services/membership/subscription.service.js");
const { resolveEntitlements } =
  await import("../../src/services/membership/entitlement.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { HistoryTargetType, SYSTEM_ACTOR_ID } =
  await import("../../src/services/history/constants.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The scheduled lifecycle sweep (M48 T48.3b).
 *
 * Subscriptions end on their own and the transition must be exactly-once. The
 * visible symptom of getting it wrong is a double notification; the invisible
 * one is an entitlement that outlives its subscription because the cache was
 * never invalidated.
 *
 * Idempotency here is a CONDITIONAL UPDATE rather than a check-then-write, so
 * the assertion that matters is not "running it twice changes nothing" — that
 * would pass for a sweep that simply found nothing the second time — but that
 * two workers RACING the same row produce exactly one transition and exactly
 * one history entry.
 */
describe("subscription lifecycle sweep (M48 T48.3b)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };
  const org = { organizationId: ROOT_ORGANIZATION_ID };

  let planId: string;
  let noGracePlanId: string;
  let userId: string;

  const DAY = 86_400_000;
  const now = new Date("2026-06-01T00:00:00Z");
  const past = new Date(now.getTime() - 40 * DAY);

  beforeEach(async () => {
    await resetDatabase();
    await bustEntitlements();
    const a = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const b = (await createPlanCategory(actor, { key: "strict", name: "Strict" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId: a,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        graceDays: 10,
        entitlements: ["content.read"],
      })
    ).plan.id;
    noGracePlanId = (
      await createPlan(actor, {
        key: "strict",
        name: "Strict",
        categoryId: b,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        graceDays: 0,
        entitlements: ["media.download"],
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "a@example.com" } })).id;
  });

  /** A subscription whose 30-day term ended 10 days ago. */
  const lapsed = async (plan = planId) =>
    (await activate({ userId, planId: plan, source: "PURCHASED", startsAt: past })).subscription;

  // --- AC1: exactly once, and a second run changes nothing further ---------

  it("moves an ended subscription into grace, once", async () => {
    const sub = await lapsed();
    const first = await sweepSubscriptionLifecycle(now);
    expect(first.enteredGrace).toBe(1);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(row.status).toBe("ACTIVE"); // grace is not a status
    expect(row.graceEndsAt?.toISOString()).toBe(
      new Date(row.endsAt!.getTime() + 10 * DAY).toISOString(),
    );

    const second = await sweepSubscriptionLifecycle(now);
    expect(second.enteredGrace, "a second run must find nothing left to do").toBe(0);
    expect(await historyFor(sub.id)).toHaveLength(2); // CREATE + the one transition
  });

  it("expires a subscription whose grace has run out, once", async () => {
    const sub = await lapsed();
    await sweepSubscriptionLifecycle(now);

    // Ten days of grace from an end date 10 days ago — so it lapses now.
    const after = new Date(now.getTime() + 11 * DAY);
    const run = await sweepSubscriptionLifecycle(after);
    expect(run.expired).toBe(1);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).status).toBe(
      "EXPIRED",
    );

    expect((await sweepSubscriptionLifecycle(after)).expired).toBe(0);
  });

  it("expires straight away when the plan gives no grace at all", async () => {
    const sub = await lapsed(noGracePlanId);
    const run = await sweepSubscriptionLifecycle(now);

    expect(run.enteredGrace).toBe(0);
    expect(run.expired).toBe(1);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(row.status).toBe("EXPIRED");
    // No grace date invented — zero grace is a configuration, not a missing one.
    expect(row.graceEndsAt).toBeNull();
  });

  it("leaves a subscription still inside its term alone", async () => {
    const sub = (
      await activate({
        userId,
        planId,
        source: "PURCHASED",
        startsAt: new Date(now.getTime() - 5 * DAY),
      })
    ).subscription;

    const run = await sweepSubscriptionLifecycle(now);
    expect(run).toEqual({ enteredGrace: 0, expired: 0 });
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(row.status).toBe("ACTIVE");
    expect(row.graceEndsAt).toBeNull();
  });

  /**
   * The assertion idempotency actually needs, tested where the property lives.
   *
   * ⚠️ Racing two whole SWEEPS does not test this. Their two `findMany` reads
   * serialise on the connection pool, so the second sweep simply finds nothing
   * and the assertion passes whether the update is conditional or not — that
   * version stayed green with the guard removed, which is how this test came to
   * be written against the transition itself.
   *
   * Here both callers have already "read" by construction: they are handed the
   * same id and race the conditional update directly. Exactly one may win.
   */
  it("lets exactly one of two concurrent callers move the same row into grace", async () => {
    const sub = await lapsed();
    const graceEndsAt = new Date(now.getTime() + 10 * DAY);

    const results = await Promise.all([
      enterGrace(sub.id, userId, graceEndsAt),
      enterGrace(sub.id, userId, graceEndsAt),
    ]);

    expect(results.filter(Boolean), "exactly one worker may move the row").toHaveLength(1);
    // …and exactly one history row, or the customer is notified twice.
    expect(await historyFor(sub.id)).toHaveLength(2); // CREATE + one transition
  });

  it("lets exactly one of two concurrent callers expire the same row", async () => {
    const sub = await lapsed();
    const results = await Promise.all([
      expireSubscription(sub.id, userId),
      expireSubscription(sub.id, userId),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).status).toBe(
      "EXPIRED",
    );
    expect(await historyFor(sub.id)).toHaveLength(2);
  });

  it("still finds nothing to do on a second sweep", async () => {
    await lapsed();
    await sweepSubscriptionLifecycle(now);
    expect(await sweepSubscriptionLifecycle(now)).toEqual({ enteredGrace: 0, expired: 0 });
  });

  // --- AC3: the entitlement cache follows the transition -------------------

  it("stops the entitlement resolving once grace has run out", async () => {
    await lapsed();
    // Inside grace: still entitled, which is D48.2.
    await sweepSubscriptionLifecycle(now);
    expect((await resolveEntitlements(userId, { ...org, at: now })).keys.has("content.read")).toBe(
      true,
    );

    const after = new Date(now.getTime() + 11 * DAY);
    await sweepSubscriptionLifecycle(after);
    expect(
      (await resolveEntitlements(userId, { ...org, at: after })).keys.has("content.read"),
      "access must stop on the next request after the transition",
    ).toBe(false);
  });

  // --- AC5: attributed to the SYSTEM actor ---------------------------------

  it("attributes the sweep's transition to the system, never to nobody", async () => {
    const sub = await lapsed();
    await sweepSubscriptionLifecycle(now);

    const records = await historyFor(sub.id);
    const transition = records.at(-1)!;
    // A worker sweep is not "nobody" — it is the system, and saying so is both
    // honest and distinguishable from a bug that lost the actor.
    expect(transition.actorId).toBe(SYSTEM_ACTOR_ID);
    expect(transition.actorKind).toBe("SYSTEM");
    expect(transition.operation).toBe("UPDATE");
  });

  // --- AC2/AC4: bounded per run, and a backlog drains across runs -----------

  it("is bounded per run, and a backlog completes across runs", async () => {
    // Five lapsed subscriptions, swept two at a time.
    const users = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        prisma.user.create({ data: { email: `b${i}-${Date.now()}@x.com` } }),
      ),
    );
    for (const u of users) {
      await activate({ userId: u.id, planId, source: "PURCHASED", startsAt: past });
    }

    const first = await sweepSubscriptionLifecycle(now, 2);
    expect(first.enteredGrace, "a run must not exceed its page").toBe(2);
    const second = await sweepSubscriptionLifecycle(now, 2);
    expect(second.enteredGrace).toBe(2);
    const third = await sweepSubscriptionLifecycle(now, 2);
    // The fifth, plus the one from `beforeEach`'s user if it exists — bounded
    // by what is actually due rather than by the page.
    expect(third.enteredGrace).toBe(1);
    expect(await sweepSubscriptionLifecycle(now, 2)).toEqual({ enteredGrace: 0, expired: 0 });

    // Every one of them moved: an interrupted sweep loses at most the page in
    // flight, and every row it already moved stays moved.
    expect(
      await prisma.subscription.count({ where: { graceEndsAt: null, status: "ACTIVE" } }),
    ).toBe(0);
  });

  // --- the grace setting ----------------------------------------------------

  it("falls back to the instance setting when a plan does not say", async () => {
    const c = (await createPlanCategory(actor, { key: "quiet", name: "Quiet" })).category.id;
    const silentPlanId = (
      await createPlan(actor, {
        key: "quiet",
        name: "Quiet",
        categoryId: c,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
      })
    ).plan.id;
    await prisma.setting.create({
      data: {
        key: GRACE_DAYS_SETTING_KEY,
        group: "commerce",
        label: GRACE_DAYS_SETTING_KEY,
        type: "NUMBER",
        value: 3,
      },
    });

    const sub = (
      await activate({ userId, planId: silentPlanId, source: "PURCHASED", startsAt: past })
    ).subscription;
    await sweepSubscriptionLifecycle(now);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(row.graceEndsAt?.toISOString()).toBe(
      new Date(row.endsAt!.getTime() + 3 * DAY).toISOString(),
    );
  });

  it("uses the documented default when neither the plan nor the instance says", async () => {
    const c = (await createPlanCategory(actor, { key: "plain", name: "Plain" })).category.id;
    const plainPlanId = (
      await createPlan(actor, {
        key: "plain",
        name: "Plain",
        categoryId: c,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
      })
    ).plan.id;
    const sub = (
      await activate({ userId, planId: plainPlanId, source: "PURCHASED", startsAt: past })
    ).subscription;
    await sweepSubscriptionLifecycle(now);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(row.graceEndsAt?.toISOString()).toBe(
      new Date(row.endsAt!.getTime() + DEFAULT_GRACE_DAYS * DAY).toISOString(),
    );
  });

  async function historyFor(subscriptionId: string) {
    return prisma.changeRecord.findMany({
      where: { targetType: HistoryTargetType.Subscription, targetId: subscriptionId },
      orderBy: { occurredAt: "asc" },
    });
  }
});
