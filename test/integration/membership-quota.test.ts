import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate } = await import("../../src/services/membership/subscription.service.js");
const { consumeQuota, creditQuota, derivedBalance, readBalance, reconcileQuota } =
  await import("../../src/services/membership/quota.service.js");
const { resolveEntitlements } =
  await import("../../src/services/membership/entitlement.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The append-only usage ledger and its derived balance (M48 T48.3a).
 *
 * The precedent's `remaining_value` is a mutable float decremented in place,
 * and the assertion it could not make is AC2: two concurrent consumptions that
 * would together exceed the allowance, one of which must fail.
 *
 * 🔴 #573 is the shape this must not reproduce — two concurrent refunds both
 * call the provider because the read sits OUTSIDE the transaction. So the test
 * that matters here does not call the service twice in sequence; it forces two
 * consumptions to overlap, ordered by a barrier that observes the database.
 * `setTimeout` orders nothing.
 */
describe("membership quota ledger (M48 T48.3a)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let meteredPlanId: string;
  let timedPlanId: string;
  let bothPlanId: string;
  let userId: string;

  beforeEach(async () => {
    await resetDatabase();
    await bustEntitlements();
    const a = (await createPlanCategory(actor, { key: "packs", name: "Packs" })).category.id;
    const b = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const c = (await createPlanCategory(actor, { key: "combo", name: "Combo" })).category.id;

    meteredPlanId = (
      await createPlan(actor, {
        key: "pack",
        name: "Pack",
        categoryId: a,
        volumeType: "QUOTA",
        quotaAmount: 10,
        quotaUnit: "downloads",
        entitlements: ["media.download"],
      })
    ).plan.id;
    timedPlanId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId: b,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: ["content.read"],
      })
    ).plan.id;
    bothPlanId = (
      await createPlan(actor, {
        key: "combo",
        name: "Combo",
        categoryId: c,
        volumeType: "BOTH",
        termUnit: "MONTH",
        termCount: 12,
        quotaAmount: 3,
        quotaUnit: "articles",
        entitlements: ["catalog.view"],
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "a@example.com" } })).id;
  });

  const metered = async () =>
    (await activate({ userId, planId: meteredPlanId, source: "PURCHASED" })).subscription;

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

  // --- AC1: a row is written and the balance moves with it ------------------

  it("writes a usage row and moves the derived balance by the same amount", async () => {
    const sub = await metered();
    expect((await readBalance(sub.id)).remaining).toBe(10);

    await consumeQuota({ subscriptionId: sub.id, amount: 3, reason: "download" });

    const rows = await prisma.membershipUsage.findMany({ where: { subscriptionId: sub.id } });
    expect(rows).toHaveLength(1);
    // Signed: consumption is a NEGATIVE delta to the remaining balance.
    expect(rows[0]!.amount).toBe(-3);
    expect(rows[0]!.kind).toBe("CONSUME");

    expect((await readBalance(sub.id)).remaining).toBe(7);
    // …and the cached figure agrees with the ledger, which is the whole claim.
    expect(await derivedBalance(sub.id)).toBe(7);
  });

  it("credits back as a POSITIVE entry rather than by editing the balance", async () => {
    const sub = await metered();
    await consumeQuota({ subscriptionId: sub.id, amount: 4, reason: "download" });
    await creditQuota({ subscriptionId: sub.id, amount: 1, reason: "the file was corrupt" });

    // Two rows, not one edited row. The ledger explains how it got to 7.
    const rows = await prisma.membershipUsage.findMany({
      where: { subscriptionId: sub.id },
      orderBy: { occurredAt: "asc" },
    });
    expect(rows.map((r) => r.amount)).toEqual([-4, 1]);
    expect(await derivedBalance(sub.id)).toBe(7);
    expect((await readBalance(sub.id)).remaining).toBe(7);
  });

  // --- AC2: no over-consumption under GENUINE concurrency -------------------

  /**
   * The lock is taken BEFORE the balance is read.
   *
   * This is the property #573 lacks — there, the read sits outside the
   * transaction, so two refunds both decide to call the provider. Here, a
   * consumption that arrives while another holds the subscription's row must
   * WAIT rather than read a balance that is about to change. Proved by holding
   * the lock from outside and observing that the consumption blocks on it: an
   * observable server-side fact, not elapsed time.
   */
  it("blocks on the subscription's row lock rather than reading a stale balance", async () => {
    const sub = await metered();

    let releaseHolder: () => void = () => {};
    let announceHeld: () => void = () => {};
    const lockIsHeld = new Promise<void>((resolve) => {
      announceHeld = resolve;
    });
    const mayRelease = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });

    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "subscriptions" WHERE "id" = ${sub.id} FOR UPDATE`;
      // Announced AFTER the lock is held, never before it is asked for.
      announceHeld();
      await mayRelease;
    });

    await lockIsHeld;
    const blocked = consumeQuota({ subscriptionId: sub.id, amount: 6, reason: "waits" });
    // If the service read the balance before locking, nothing would ever block.
    await waitForABlockedSession();

    releaseHolder();
    await holder;
    await blocked;

    expect((await readBalance(sub.id)).remaining).toBe(4);
  });

  it("lets exactly one of two concurrent overdrawing consumptions win", async () => {
    const sub = await metered();
    // 6 + 6 against an allowance of 10: one fits, the other cannot.
    const results = await Promise.allSettled([
      consumeQuota({ subscriptionId: sub.id, amount: 6, reason: "racer-a" }),
      consumeQuota({ subscriptionId: sub.id, amount: 6, reason: "racer-b" }),
    ]);

    expect(
      results.filter((r) => r.status === "fulfilled"),
      "exactly one of two overdrawing consumptions may win",
    ).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

    // One row, not two — the loser wrote nothing. And the cached figure agrees
    // with the ledger, which is the assertion the precedent's float could not
    // make.
    expect(await prisma.membershipUsage.count({ where: { subscriptionId: sub.id } })).toBe(1);
    const balance = await readBalance(sub.id);
    expect(balance.remaining).toBe(4);
    expect(balance.remaining).toBe(await derivedBalance(sub.id));
  });

  it("never lets the balance go negative under a burst of concurrent consumption", async () => {
    const sub = await metered();
    // Ten concurrent takes of 2 against an allowance of 10: five must win.
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        consumeQuota({ subscriptionId: sub.id, amount: 2, reason: `burst-${i}` }),
      ),
    );
    const won = results.filter((r) => r.status === "fulfilled").length;

    expect(won, "exactly five takes of two fit into ten").toBe(5);
    const balance = await readBalance(sub.id);
    expect(balance.remaining).toBe(0);
    expect(balance.remaining).toBe(await derivedBalance(sub.id));
    // The database's own backstop, independent of the service's arithmetic.
    expect(balance.remaining).toBeGreaterThanOrEqual(0);
  });

  it("refuses rather than clamping when there is not enough left", async () => {
    const sub = await metered();
    await consumeQuota({ subscriptionId: sub.id, amount: 8, reason: "download" });

    // Silently taking the remaining 2 would tell the caller it got 5, and the
    // caller has usually already done the thing it was paying for.
    await expect(
      consumeQuota({ subscriptionId: sub.id, amount: 5, reason: "too much" }),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "membership.quota_exhausted" });
    expect((await readBalance(sub.id)).remaining).toBe(2);
  });

  // --- AC6: idempotency -----------------------------------------------------

  it("counts a repeated consumption with the same key exactly once", async () => {
    const sub = await metered();
    const once = {
      subscriptionId: sub.id,
      amount: 3,
      reason: "download",
      idempotencyKey: "grant-1",
    };

    await consumeQuota(once);
    await consumeQuota(once);
    await consumeQuota(once);

    expect(await prisma.membershipUsage.count({ where: { subscriptionId: sub.id } })).toBe(1);
    expect((await readBalance(sub.id)).remaining).toBe(7);
  });

  it("counts two DIFFERENT keys twice", async () => {
    const sub = await metered();
    await consumeQuota({ subscriptionId: sub.id, amount: 3, reason: "a", idempotencyKey: "k1" });
    await consumeQuota({ subscriptionId: sub.id, amount: 3, reason: "b", idempotencyKey: "k2" });
    expect((await readBalance(sub.id)).remaining).toBe(4);
  });

  /**
   * #705 — the idempotency key is globally unique and caller-minted, so it
   * carries nothing about the subscription it was minted for. Looked up alone,
   * a key another subscriber had already used answered with THEIR balance and
   * a success, and wrote nothing.
   *
   * The corpus is asserted before the narrowing is. A test that only checked
   * the second call's outcome would pass against an implementation that could
   * not see the other row at all, which is a different thing from one that can
   * see it and declines to.
   */
  it("#705 — a key another subscription has used is not this subscription's answer", async () => {
    const mine = await metered();
    const otherUser = (await prisma.user.create({ data: { email: "b@example.com" } })).id;
    const theirs = (
      await activate({ userId: otherUser, planId: meteredPlanId, source: "PURCHASED" })
    ).subscription;

    await consumeQuota({
      subscriptionId: theirs.id,
      amount: 4,
      reason: "theirs",
      idempotencyKey: "shared-key",
    });
    await consumeQuota({
      subscriptionId: mine.id,
      amount: 1,
      reason: "mine",
      idempotencyKey: "mine-key",
    });

    // The corpus: two ledgers, both real, and the unbounded lookup this read
    // used to do reaches straight across from one to the other.
    expect(await prisma.membershipUsage.count({ where: { subscriptionId: theirs.id } })).toBe(1);
    expect(await prisma.membershipUsage.count({ where: { subscriptionId: mine.id } })).toBe(1);
    const unbounded = await prisma.membershipUsage.findUnique({
      where: { idempotencyKey: "shared-key" },
      select: { subscriptionId: true },
    });
    expect(
      unbounded?.subscriptionId,
      "the unbounded lookup does not cross — nothing to prove",
    ).toBe(theirs.id);

    // Now the narrowing. Presenting their key against my subscription must not
    // hand back their balance; the globally unique index refuses the write,
    // which is what the column's own schema comment says should happen.
    await expect(
      consumeQuota({
        subscriptionId: mine.id,
        amount: 2,
        reason: "replay",
        idempotencyKey: "shared-key",
      }),
    ).rejects.toThrow();

    // And neither ledger moved because of it.
    expect((await readBalance(theirs.id)).remaining).toBe(6);
    expect((await readBalance(mine.id)).remaining).toBe(9);
  });

  it("#705 — and the same for the credit direction", async () => {
    const mine = await metered();
    const otherUser = (await prisma.user.create({ data: { email: "c@example.com" } })).id;
    const theirs = (
      await activate({ userId: otherUser, planId: meteredPlanId, source: "PURCHASED" })
    ).subscription;

    await consumeQuota({ subscriptionId: theirs.id, amount: 4, reason: "spend" });
    await creditQuota({
      subscriptionId: theirs.id,
      amount: 2,
      reason: "goodwill",
      idempotencyKey: "credit-key",
    });

    await expect(
      creditQuota({
        subscriptionId: mine.id,
        amount: 2,
        reason: "replay",
        idempotencyKey: "credit-key",
      }),
    ).rejects.toThrow();
    expect((await readBalance(mine.id)).remaining).toBe(10);
  });

  // --- AC4/AC5: depletion ends the entitlement, whichever comes first -------

  it("stops entitling once the allowance is gone, on the next check", async () => {
    const sub = await metered();
    expect(
      (await resolveEntitlements(userId, { organizationId: ROOT_ORGANIZATION_ID })).keys.has(
        "media.download",
      ),
    ).toBe(true);

    await consumeQuota({ subscriptionId: sub.id, amount: 10, reason: "all of it" });

    expect(
      (await resolveEntitlements(userId, { organizationId: ROOT_ORGANIZATION_ID })).keys.has(
        "media.download",
      ),
      "a depleted allowance must stop entitling on the next check",
    ).toBe(false);
  });

  it("ends a BOTH plan on whichever limit is reached first — the allowance", async () => {
    const sub = (await activate({ userId, planId: bothPlanId, source: "PURCHASED" })).subscription;
    const org = { organizationId: ROOT_ORGANIZATION_ID };
    expect((await resolveEntitlements(userId, org)).keys.has("catalog.view")).toBe(true);

    // The term has eleven months to run; the allowance does not.
    await consumeQuota({ subscriptionId: sub.id, amount: 3, reason: "all three" });
    expect((await resolveEntitlements(userId, org)).keys.has("catalog.view")).toBe(false);
  });

  it("ends a BOTH plan on whichever limit is reached first — the term", async () => {
    const startsAt = new Date("2026-01-01T00:00:00Z");
    const sub = (await activate({ userId, planId: bothPlanId, source: "PURCHASED", startsAt }))
      .subscription;
    // Allowance untouched: two of three left.
    await consumeQuota({ subscriptionId: sub.id, amount: 1, reason: "one" });

    const org = { organizationId: ROOT_ORGANIZATION_ID };
    expect(
      (
        await resolveEntitlements(userId, { ...org, at: new Date("2026-06-01T00:00:00Z") })
      ).keys.has("catalog.view"),
    ).toBe(true);
    expect(
      (
        await resolveEntitlements(userId, { ...org, at: new Date("2027-06-01T00:00:00Z") })
      ).keys.has("catalog.view"),
      "the term ending must stop it even with allowance left",
    ).toBe(false);
  });

  it("refuses to meter a plan bounded only by time", async () => {
    const sub = (await activate({ userId, planId: timedPlanId, source: "PURCHASED" })).subscription;
    // A caller metering against it believes it is bounded, and it is not.
    await expect(
      consumeQuota({ subscriptionId: sub.id, amount: 1, reason: "nope" }),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "membership.quota_not_metered" });
  });

  // --- AC3: reconciliation reports, and corrects only when asked ------------

  it("reports drift and changes nothing by default", async () => {
    const sub = await metered();
    await consumeQuota({ subscriptionId: sub.id, amount: 3, reason: "download" });

    // Corrupt the CACHE, leaving the ledger correct — which is exactly the
    // shape a broken write path produces.
    await prisma.subscription.update({ where: { id: sub.id }, data: { quotaRemaining: 9 } });

    const report = await reconcileQuota();
    expect(report.drift).toHaveLength(1);
    expect(report.drift[0]).toMatchObject({
      subscriptionId: sub.id,
      cached: 9,
      ledger: 7,
      drift: 2,
    });
    expect(report.corrected).toBe(0);
    // Untouched. A self-healing reconciler destroys the evidence of the bug
    // that caused the drift.
    expect((await readBalance(sub.id)).remaining).toBe(9);
  });

  it("corrects with a compensating ENTRY, never by overwriting", async () => {
    const sub = await metered();
    await consumeQuota({ subscriptionId: sub.id, amount: 3, reason: "download" });
    await prisma.subscription.update({ where: { id: sub.id }, data: { quotaRemaining: 9 } });

    const report = await reconcileQuota({ correct: true, actorId: "admin_1" });
    expect(report.corrected).toBe(1);

    // The ledger now explains its own repair: -3, then +2.
    const rows = await prisma.membershipUsage.findMany({
      where: { subscriptionId: sub.id },
      orderBy: { occurredAt: "asc" },
    });
    expect(rows.map((r) => r.amount)).toEqual([-3, 2]);
    expect(rows[1]!.kind).toBe("ADJUSTMENT");
    expect(rows[1]!.reason).toContain("reconciliation");

    // …and after the repair the two agree exactly, which is the point.
    expect(await derivedBalance(sub.id)).toBe(9);
    expect((await readBalance(sub.id)).remaining).toBe(9);
    expect((await reconcileQuota()).drift).toEqual([]);
  });

  it("finds no drift when nothing is wrong", async () => {
    const sub = await metered();
    await consumeQuota({ subscriptionId: sub.id, amount: 3, reason: "download" });
    const report = await reconcileQuota();
    expect(report.checked).toBeGreaterThan(0);
    expect(report.drift).toEqual([]);
  });

  // --- the ledger is append-only --------------------------------------------

  it("exposes no update or delete path for a movement", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(
      new URL("../../src/services/membership/quota.service.ts", import.meta.url),
      "utf8",
    );
    // A correction is a compensating entry. There is deliberately no other way,
    // and a grep is what keeps it that way when somebody adds a "fix it"
    // helper next year.
    for (const forbidden of [
      "membershipUsage.update",
      "membershipUsage.delete",
      "membershipUsage.deleteMany",
      "membershipUsage.upsert",
    ]) {
      expect(source.includes(forbidden), `the ledger must be append-only: ${forbidden}`).toBe(
        false,
      );
    }
  });
});
