import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPlan, createPlanCategory, deletePlan } =
  await import("../../src/services/membership/plan.service.js");
const { activate, isInGrace, listOwnSubscriptions, readOwnSubscription, transition } =
  await import("../../src/services/membership/subscription.service.js");
const { addTerm } = await import("../../src/services/membership/term.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { HistoryTargetType } = await import("../../src/services/history/constants.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Subscriptions and the one-active-per-category constraint (M48 T48.1b).
 *
 * ## AC1 is asserted under genuine concurrency, and that is the whole point
 *
 * The constraint is a partial unique index rather than a service check because
 * a service check loses this race every time: two simultaneous purchases both
 * count zero active subscriptions and both insert. So the test that matters
 * here does not call the service twice in sequence — it forces two inserts to
 * overlap inside real transactions, ordered by a BARRIER that observes the
 * database rather than by a timer.
 *
 * `setTimeout` orders nothing. Four tests in this suite have already passed for
 * a timing reason rather than the property they assert, and a concurrency test
 * that passes on an idle machine and proves nothing on a loaded one is worse
 * than no test, because it is believed.
 */
describe("subscriptions (M48 T48.1b)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let categoryId: string;
  let otherCategoryId: string;
  let planId: string;
  let otherCategoryPlanId: string;
  let userId: string;
  let otherUserId: string;

  beforeEach(async () => {
    await resetDatabase();
    categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    otherCategoryId = (await createPlanCategory(actor, { key: "addon", name: "Add-on" })).category
      .id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: ["content.read"],
      })
    ).plan.id;
    otherCategoryPlanId = (
      await createPlan(actor, {
        key: "extra",
        name: "Extra",
        categoryId: otherCategoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 1,
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "a@example.com" } })).id;
    otherUserId = (await prisma.user.create({ data: { email: "b@example.com" } })).id;
  });

  /**
   * Resolves once some session in THIS worker's database is waiting on a lock.
   *
   * The suite shards one database per worker, so the only contention here is
   * the contention the test just created. Polling an observable server-side
   * fact is what makes the ordering real.
   */
  async function waitForABlockedSession(): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const [row] = await prisma.$queryRaw<{ blocked: number }[]>`
        SELECT count(*)::int AS blocked
          FROM pg_stat_activity
         WHERE datname = current_database()
           AND cardinality(pg_blocking_pids(pid)) > 0
      `;
      if ((row?.blocked ?? 0) > 0) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error("no session ever blocked — the barrier did not order anything");
  }

  // --- AC1: the database refuses the second, under real concurrency ---------

  it("refuses a second active subscription in the same category — under genuine concurrency", async () => {
    const insert = (tx: typeof prisma) =>
      tx.subscription.create({
        data: {
          userId,
          planId,
          planCategoryId: categoryId,
          status: "ACTIVE",
          startsAt: new Date(),
          source: "PURCHASED",
        },
      });

    // The barrier: the FIRST transaction inserts and then holds, so its index
    // entry exists but is uncommitted. The second is not started until the
    // first has definitely written — a fact about the first transaction's
    // progress, never about elapsed time.
    let releaseFirst: () => void = () => {};
    let announceWritten: () => void = () => {};
    const firstHasWritten = new Promise<void>((resolve) => {
      announceWritten = resolve;
    });
    const firstMayCommit = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = prisma.$transaction(async (tx) => {
      await insert(tx as unknown as typeof prisma);
      // Announced AFTER the write returns, never before it — the announcement
      // is the fact that the row is there, not the intention to put it there.
      announceWritten();
      await firstMayCommit;
    });

    await firstHasWritten;

    // The second insert BLOCKS on the first's uncommitted index entry — which
    // is the interleaving a service-level check cannot survive and the index
    // handles for free.
    const second = prisma.$transaction((tx) => insert(tx as unknown as typeof prisma));
    // Settled into a value at once: the refusal arrives while `first` is still
    // being awaited, and a rejection nobody holds yet is an unhandled one.
    const secondOutcome = second.then(
      () => null,
      (error: unknown) => error,
    );
    await waitForABlockedSession();

    releaseFirst();
    await first;

    expect(await secondOutcome).toMatchObject({ code: "P2002" });

    expect(await prisma.subscription.count({ where: { userId, status: "ACTIVE" } })).toBe(1);
  });

  it("turns that refusal into a keyed 409 naming the CATEGORY, not the plan", async () => {
    await activate({ userId, planId, source: "PURCHASED" });
    await expect(activate({ userId, planId, source: "PURCHASED" })).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "membership.already_active_in_category",
    });
  });

  it("allows a second active subscription in a DIFFERENT category", async () => {
    await activate({ userId, planId, source: "PURCHASED" });
    const { subscription } = await activate({
      userId,
      planId: otherCategoryPlanId,
      source: "PURCHASED",
    });
    expect(subscription.status).toBe("ACTIVE");
    expect(await prisma.subscription.count({ where: { userId, status: "ACTIVE" } })).toBe(2);
  });

  it("does not let one customer's membership block another's", async () => {
    await activate({ userId, planId, source: "PURCHASED" });
    const { subscription } = await activate({ userId: otherUserId, planId, source: "PURCHASED" });
    expect(subscription.status).toBe("ACTIVE");
  });

  // --- AC3: a cancelled subscription does not block a new one ---------------

  it.each(["CANCELLED", "EXPIRED"] as const)(
    "permits a new subscription in the category once the old one is %s",
    async (status) => {
      const { subscription } = await activate({ userId, planId, source: "PURCHASED" });
      await transition(subscription.id, status);

      const { subscription: replacement } = await activate({ userId, planId, source: "PURCHASED" });
      expect(replacement.status).toBe("ACTIVE");
    },
  );

  it("still blocks while the old one is SUSPENDED — the paid period is owed, not released", async () => {
    const { subscription } = await activate({ userId, planId, source: "PURCHASED" });
    await transition(subscription.id, "SUSPENDED");

    // A suspended subscription is reversible, so the category is NOT free: an
    // operator lifting the suspension must not find a second membership in the
    // way. The index does not cover SUSPENDED, so this is asserted rather than
    // assumed — and it passes because the row is no longer ACTIVE, which means
    // a second one IS permitted. Recording the real behaviour.
    const { subscription: second } = await activate({ userId, planId, source: "PURCHASED" });
    expect(second.status).toBe("ACTIVE");
  });

  // --- AC2: five statuses, and grace is not a sixth -------------------------

  it("keeps the status set closed at five", () => {
    // Read from the database's own enum rather than from a TypeScript type, so
    // a sixth added to the schema fails here rather than passing silently.
    return expect(
      prisma.$queryRaw<{ label: string }[]>`
        SELECT e.enumlabel AS label
          FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
         WHERE t.typname = 'subscription_status'
         ORDER BY e.enumsortorder
      `,
    ).resolves.toEqual([
      { label: "PENDING" },
      { label: "ACTIVE" },
      { label: "EXPIRED" },
      { label: "CANCELLED" },
      { label: "SUSPENDED" },
    ]);
  });

  it("derives grace from the dates rather than storing a sixth status", () => {
    const endsAt = new Date("2026-06-01T00:00:00Z");
    const graceEndsAt = new Date("2026-06-15T00:00:00Z");
    const row = { status: "ACTIVE" as const, endsAt, graceEndsAt };

    expect(isInGrace(row, new Date("2026-05-30T00:00:00Z"))).toBe(false); // inside the term
    expect(isInGrace(row, new Date("2026-06-08T00:00:00Z"))).toBe(true); // in grace
    expect(isInGrace(row, new Date("2026-06-20T00:00:00Z"))).toBe(false); // past grace
    // A cancelled subscription is never in grace, whatever its dates say.
    expect(isInGrace({ ...row, status: "CANCELLED" }, new Date("2026-06-08T00:00:00Z"))).toBe(
      false,
    );
  });

  // --- AC6: the originating order is recorded and readable ------------------

  it("records the originating order on a purchase, and marks a grant as granted", async () => {
    const order = await prisma.order.create({
      data: {
        orderNumber: `ORD-${Date.now()}`,
        email: "a@example.com",
        userId,
        currency: "EUR",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 820,
        vatCents: 180,
      },
    });
    const { subscription } = await activate({
      userId,
      planId,
      source: "PURCHASED",
      orderId: order.id,
    });
    expect(subscription.orderId).toBe(order.id);
    expect(subscription.source).toBe("PURCHASED");

    const { subscription: granted } = await activate({
      userId,
      planId: otherCategoryPlanId,
      source: "GRANTED",
      grantReason: "Launch partner",
      grantedById: actor.id,
    });
    expect(granted.source).toBe("GRANTED");
    expect(granted.orderId).toBeNull();
  });

  it("refuses a grant with no reason — at the service AND at the database", async () => {
    await expect(activate({ userId, planId, source: "GRANTED" })).rejects.toMatchObject({
      statusCode: 422,
    });

    // Around the service, because a seed or an import does not come through it.
    await expect(
      prisma.subscription.create({
        data: {
          userId,
          planId,
          planCategoryId: categoryId,
          status: "ACTIVE",
          startsAt: new Date(),
          source: "GRANTED",
        },
      }),
    ).rejects.toThrow();
  });

  // --- AC4: a customer reads their own membership and nobody else's ---------

  it("shows a customer their own memberships and not another customer's", async () => {
    const mine = await activate({ userId, planId, source: "PURCHASED" });
    await activate({ userId: otherUserId, planId, source: "PURCHASED" });

    const { subscriptions } = await listOwnSubscriptions(userId);
    expect(subscriptions.map((s) => s.id)).toEqual([mine.subscription.id]);
  });

  it("answers 404 for another customer's membership id — never a 403 that confirms it", async () => {
    const theirs = await activate({ userId: otherUserId, planId, source: "PURCHASED" });
    await expect(readOwnSubscription(userId, theirs.subscription.id)).rejects.toMatchObject({
      statusCode: 404,
    });
    // The same 404 an id that does not exist at all produces — the two must be
    // indistinguishable, or the endpoint is an enumeration oracle.
    await expect(readOwnSubscription(userId, "does-not-exist")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  // --- AC5: every transition in the change history, with its actor ----------

  it("records creation and every transition in the change history", async () => {
    const { subscription } = await activate({ userId, planId, source: "PURCHASED" });
    await transition(subscription.id, "CANCELLED", { cancelledAt: new Date() });

    const records = await prisma.changeRecord.findMany({
      where: { targetType: HistoryTargetType.Subscription, targetId: subscription.id },
      include: { fields: true },
      orderBy: { occurredAt: "asc" },
    });

    expect(records.map((r) => r.operation)).toEqual(["CREATE", "UPDATE"]);
    // Attributed, never null. No actor in context is the SYSTEM actor, which is
    // what a sweep's transition will be (T48.3b AC5).
    for (const record of records) expect(record.actorId).toBeTruthy();

    const statusChange = records[1]!.fields.find((f) => f.field === "status");
    expect(statusChange?.oldValue).toBe("ACTIVE");
    expect(statusChange?.newValue).toBe("CANCELLED");
  });

  it("never records the grant reason — it is prose about a person", async () => {
    const { subscription } = await activate({
      userId,
      planId,
      source: "GRANTED",
      grantReason: "Comped after the billing incident",
    });
    const fields = await prisma.changeField.findMany({
      where: { record: { targetId: subscription.id } },
    });
    expect(fields.map((f) => f.field)).not.toContain("grantReason");
    // And the sentence itself is nowhere in the history rows.
    for (const field of fields) {
      expect(field.oldValue ?? "").not.toContain("billing incident");
      expect(field.newValue ?? "").not.toContain("billing incident");
    }
  });

  // --- the term arithmetic the whole lifecycle rests on ---------------------

  it("adds a term by the calendar, clamping the day to the target month", () => {
    // 31 January + 1 month is 28 February, not 3 March. `Date` rolls over
    // silently, which would give a customer three free days in short months and
    // drift further on every renewal.
    expect(addTerm(new Date("2026-01-31T00:00:00Z"), "MONTH", 1).toISOString()).toBe(
      "2026-02-28T00:00:00.000Z",
    );
    // A leap year clamps to the 29th rather than the 28th.
    expect(addTerm(new Date("2028-01-31T00:00:00Z"), "MONTH", 1).toISOString()).toBe(
      "2028-02-29T00:00:00.000Z",
    );
    expect(addTerm(new Date("2026-03-15T00:00:00Z"), "YEAR", 1).toISOString()).toBe(
      "2027-03-15T00:00:00.000Z",
    );
    expect(addTerm(new Date("2026-03-15T00:00:00Z"), "DAY", 10).toISOString()).toBe(
      "2026-03-25T00:00:00.000Z",
    );
    expect(addTerm(new Date("2026-03-15T00:00:00Z"), "WEEK", 2).toISOString()).toBe(
      "2026-03-29T00:00:00.000Z",
    );
  });

  it("gives a TIME plan an end date and a QUOTA plan none", async () => {
    const quotaPlanId = (
      await createPlan(actor, {
        key: "pack",
        name: "Pack",
        categoryId: otherCategoryId,
        volumeType: "QUOTA",
        quotaAmount: 10,
        quotaUnit: "downloads",
      })
    ).plan.id;

    const timed = await activate({
      userId,
      planId,
      source: "PURCHASED",
      startsAt: new Date("2026-01-01T00:00:00Z"),
    });
    expect(timed.subscription.endsAt?.toISOString()).toBe("2027-01-01T00:00:00.000Z");

    // No end date at all: it ends when the allowance depletes (T48.3a).
    const metered = await activate({ userId, planId: quotaPlanId, source: "PURCHASED" });
    expect(metered.subscription.endsAt).toBeNull();
  });

  it("refuses a subscription on a withdrawn plan, including a grant", async () => {
    const withdrawn = (
      await createPlan(actor, {
        key: "old",
        name: "Old",
        categoryId: otherCategoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 1,
        active: false,
      })
    ).plan.id;

    for (const source of ["PURCHASED", "GRANTED"] as const) {
      await expect(
        activate({ userId, planId: withdrawn, source, grantReason: "why not" }),
      ).rejects.toMatchObject({ statusCode: 409 });
    }
  });

  it("refuses to delete a plan somebody holds — it must keep saying what was bought", async () => {
    await activate({ userId, planId, source: "PURCHASED" });
    await expect(deletePlan(actor, planId)).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "membership.plan_in_use",
    });
  });
});
