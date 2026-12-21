import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { authoriseMandate } = await import("../../src/services/membership/mandate.service.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate } = await import("../../src/services/membership/subscription.service.js");
const {
  attemptRenewal,
  dunningPolicy,
  periodKeyFor,
  sweepRenewals,
  DEFAULT_DUNNING_ATTEMPTS,
  DUNNING_ATTEMPTS_SETTING_KEY,
} = await import("../../src/services/membership/renewal.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

import type {
  MandateChargeOutcome,
  PaymentProvider,
} from "../../src/services/payments/providers/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The recurring charge run (M48 T48.4b).
 *
 * 🔴 THIS IS WHERE REAL MONEY MOVES, and #573 is the shape it must not
 * reproduce: two concurrent refunds both call the provider because the read
 * that decides sits outside the transaction.
 *
 * So the two assertions that matter are the money-losing pair — exactly one
 * charge under two racing workers, and exactly one charge under a redelivered
 * job — and both count what reached the GATEWAY rather than what reached the
 * database. A test that only counted rows would pass for an implementation that
 * charged twice and recorded once, which is precisely #573's failure.
 */
describe("membership renewal charges (M48 T48.4b)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let planId: string;
  let userId: string;
  let mandateId: string;
  let subscriptionId: string;
  let endsAt: Date;

  let outcome: MandateChargeOutcome;
  /** What actually reached the gateway. The count that matters. */
  let charges: { idempotencyKey: string; amountMinor: number }[] = [];
  /**
   * Whether another worker held the subscription's row lock at the MOMENT the
   * gateway was called. Read inside the fake rather than observed from outside,
   * so the assertion is about ORDER rather than about timing.
   */
  let lockHeldDuringCharge = false;
  let lockIsCurrentlyHeld = false;

  const DAY = 86_400_000;
  const now = new Date("2026-06-01T00:00:00Z");

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
    refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
    supportsMandates: true,
    authoriseMandate: (input) =>
      Promise.resolve({
        providerToken: `pm_${input.reference}`,
        displayBrand: "visa",
        displayLast4: "4242",
        status: "succeeded",
      }),
    chargeMandate: (input) => {
      if (lockIsCurrentlyHeld) lockHeldDuringCharge = true;
      charges.push({ idempotencyKey: input.idempotencyKey, amountMinor: input.amountMinor });
      return Promise.resolve(outcome);
    },
    revokeMandate: () => Promise.resolve(),
  };

  beforeEach(async () => {
    await resetDatabase();
    // A renewal is priced as an order is (F-158): the instance needs a currency
    // and the order workflow a first state.
    await seedOrderWorkflowForTest();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    charges = [];
    lockHeldDuringCharge = false;
    lockIsCurrentlyHeld = false;
    outcome = { kind: "succeeded", providerRef: "pi_ok", status: "succeeded" };
    addTestPaymentProvider(fake);

    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Gold membership",
        slug: "gold-membership",
        status: "PUBLISHED",
        data: { price_cents: 12000, currency: "EUR", product_kind: "SERVICE" },
      },
    });
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 1,
        productEntryId: product.id,
        entitlements: ["content.read"],
      })
    ).plan.id;

    userId = (await prisma.user.create({ data: { email: "a@example.com" } })).id;
    // Null means the flow offered no mandate (#891); the fake always offers
    // one, so a null here is the fixture and it says so.
    const authorised = await authoriseMandate({
      userId,
      providerKey: "fake",
      providerRef: "pi_present",
      reference: "ref-1",
      currencyCode: "EUR",
    });
    expect(authorised, "the fake offered no mandate to store").not.toBeNull();
    mandateId = authorised!.mandate.id;

    // A subscription whose month ended yesterday and which renews itself.
    const startsAt = new Date(now.getTime() - 31 * DAY);
    const sub = (await activate({ userId, planId, source: "PURCHASED", startsAt })).subscription;
    subscriptionId = sub.id;
    endsAt = sub.endsAt!;
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { autoRenew: true, mandateId },
    });
  });

  afterEach(() => {
    removeTestPaymentProvider("fake");
  });

  /**
   * Resolves once some session in THIS worker's database is waiting on a lock.
   *
   * Bounded by WALL TIME, not by a count of polls (#60). It was 400 turns of the
   * event loop, and each turn is one round trip to Postgres: the claim only
   * reaches the lock after pricing the renewal (F-158: some forty queries), and
   * the run needed about 45 of the 400 turns on an idle machine and 24 to 58
   * under load. A count measures how fast the database answers, which is what
   * two busy workers change; a deadline measures whether the claim got there.
   */
  async function waitForABlockedSession(): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const [row] = await prisma.$queryRaw<{ blocked: number }[]>`
        SELECT count(*)::int AS blocked
          FROM pg_stat_activity
         WHERE datname = current_database()
           AND cardinality(pg_blocking_pids(pid)) > 0
      `;
      if ((row?.blocked ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("no session ever blocked — the barrier did not order anything");
  }

  // --- AC1: exactly one charge under two racing workers ---------------------

  it("charges exactly once when two workers race the same renewal", async () => {
    const [a, b] = await Promise.all([
      attemptRenewal(subscriptionId, now),
      attemptRenewal(subscriptionId, now),
    ]);

    // What reached the GATEWAY, not what reached the database. An
    // implementation that charged twice and recorded once would pass a row
    // count — that is exactly #573's failure.
    expect(charges, "the customer must be charged once, whatever the workers do").toHaveLength(1);
    expect([a.claimed, b.claimed].filter(Boolean)).toHaveLength(1);
    expect(await prisma.subscriptionChargeAttempt.count({ where: { subscriptionId } })).toBe(1);
  });

  /**
   * A worker holding the subscription exclusively stops another from charging.
   *
   * ⚠️ WHAT THIS DOES AND DOES NOT PROVE, established by breaking each guard in
   * turn rather than by reading the code:
   *
   *   - removing the RETRY-DUE test → the racing test fails. That guard carries
   *     AC1.
   *   - removing the IS-IT-DUE guard → the redelivery test fails. That guard
   *     carries AC2.
   *   - removing `FOR UPDATE` → NOTHING fails, including this test.
   *
   * The last one is not a gap in the test; it is a fact about Postgres. The
   * claim inserts a row whose foreign key points at `subscriptions`, and an FK
   * insert takes a `FOR KEY SHARE` lock on the parent — which already conflicts
   * with the holder's `FOR UPDATE`. So the claim waits either way, and no test
   * can isolate the explicit lock from the one the foreign key takes anyway.
   *
   * The explicit lock stays, as defence in depth: it states the intent at the
   * point the read-modify-write happens, and it does not depend on an FK
   * remaining on that column. But it is NOT what makes exactly-once true — the
   * unique key and the two guards above are — and this comment says so rather
   * than letting a future reader infer otherwise from a green test.
   *
   * The assertion itself is about ORDER, not timing: the flag is read inside
   * the gateway stub, so it records what was true at the moment of the charge.
   */
  it("does not charge while another worker holds the subscription", async () => {
    let releaseHolder: () => void = () => {};
    let announceHeld: () => void = () => {};
    const lockIsHeld = new Promise<void>((resolve) => {
      announceHeld = resolve;
    });
    const mayRelease = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });

    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "subscriptions" WHERE "id" = ${subscriptionId} FOR UPDATE`;
      lockIsCurrentlyHeld = true;
      announceHeld();
      await mayRelease;
      lockIsCurrentlyHeld = false;
    });

    await lockIsHeld;
    const blocked = attemptRenewal(subscriptionId, now);
    // Something must block, or the barrier ordered nothing at all.
    await waitForABlockedSession();

    releaseHolder();
    await holder;
    const result = await blocked;

    expect(result.claimed).toBe(true);
    expect(charges).toHaveLength(1);

    // 🔒 THE ASSERTION, and it is about ORDER rather than timing.
    //
    // "Something is blocked" proves nothing on its own here: WITHOUT the lock
    // the claim sails through, the card is charged, and the run then blocks
    // later on the update that moves the end date. Both versions block; only
    // one of them takes the customer's money first. The flag is read inside the
    // gateway stub, so it records what was true at the moment of the charge
    // rather than what a poll happened to observe.
    expect(
      lockHeldDuringCharge,
      "the gateway was called while another worker held the subscription exclusively",
    ).toBe(false);
  });

  it("charges exactly once when the same job is delivered twice", async () => {
    await attemptRenewal(subscriptionId, now);
    const chargesAfterFirst = charges.length;
    expect(chargesAfterFirst).toBe(1);

    // The redelivery. The subscription has already renewed, so its period key
    // has moved on — and even if it had not, the attempt for the old period is
    // claimed.
    const again = await attemptRenewal(subscriptionId, now);
    expect(again.claimed).toBe(false);
    expect(charges.length, "a redelivered job must not charge again").toBe(chargesAfterFirst);
  });

  it("sends the attempt key to the gateway, so a redelivery is deduped there too", async () => {
    await attemptRenewal(subscriptionId, now);
    expect(charges[0]!.idempotencyKey).toBe(
      `sub:${subscriptionId}:period:${periodKeyFor(endsAt)}:attempt:1`,
    );
    // The same key is on the row, so the two can be reconciled with the gateway.
    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId },
    });
    expect(row.idempotencyKey).toBe(charges[0]!.idempotencyKey);
  });

  // --- AC3: an order, an invoice, and D48.3's date arithmetic ---------------

  it("extends from the ORIGINAL end date, never from the day it charged", async () => {
    // Charged on 1 June for a period that ended 31 May: the new end is 30 June,
    // not 1 July. Extending from the renewal date would give away a free period
    // on every cycle, and the incentive would be to always renew late (D48.3).
    const result = await attemptRenewal(subscriptionId, now);
    expect(result.outcome).toBe("SUCCEEDED");

    const expected = new Date(endsAt);
    expected.setUTCMonth(expected.getUTCMonth() + 1);
    expect(result.renewedUntil?.toISOString()).toBe(expected.toISOString());

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    expect(row.endsAt?.toISOString()).toBe(expected.toISOString());
    expect(row.paidAt).not.toBeNull();
    // …and any grace it had is cleared: it is current again.
    expect(row.graceEndsAt).toBeNull();
  });

  it("charges the plan's price at the time of renewal, and records the amount", async () => {
    await attemptRenewal(subscriptionId, now);
    expect(charges[0]!.amountMinor).toBe(12000);

    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId },
    });
    // Snapshotted on the ATTEMPT, so a price change between cycles is visible
    // in the record rather than inferred from the plan's current value (AC8).
    expect(row.amountMinor).toBe(12000);
    expect(row.currencyCode).toBe("EUR");
  });

  // --- AC7: every attempt recorded, successful or not -----------------------

  it("records every attempt with its outcome and the provider's reference", async () => {
    outcome = { kind: "soft_decline", providerRef: "pi_declined", reason: "insufficient_funds" };
    await attemptRenewal(subscriptionId, now);

    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId },
    });
    // A failed charge that leaves no trace cannot be supported: "why did my
    // membership lapse" and "how many times did you try my card" both become
    // unanswerable.
    expect(row.outcome).toBe("SOFT_DECLINE");
    expect(row.providerRef).toBe("pi_declined");
    expect(row.declineReason).toBe("insufficient_funds");
    expect(row.answeredAt).not.toBeNull();
    expect(row.mandateId).toBe(mandateId);
  });

  it("records a gateway ERROR as its own outcome and retries it like a soft decline", async () => {
    removeTestPaymentProvider("fake");
    addTestPaymentProvider({
      ...fake,
      chargeMandate: () => Promise.reject(new Error("gateway timed out")),
    });

    await attemptRenewal(subscriptionId, now);
    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId },
    });
    // A timeout tells us nothing about the card. Refusing to retry would lose a
    // customer over our own network.
    expect(row.outcome).toBe("ERROR");
    expect(row.declineReason).toContain("timed out");
    expect(row.nextAttemptAt).not.toBeNull();
  });

  // --- AC4/AC6: the dunning schedule ----------------------------------------

  it("schedules the configured retries for a soft decline, and stops at the limit", async () => {
    outcome = { kind: "soft_decline", reason: "insufficient_funds" };
    const policy = await dunningPolicy();
    expect(policy.attempts).toBe(DEFAULT_DUNNING_ATTEMPTS);

    let at = now;
    for (let n = 1; n <= policy.attempts; n += 1) {
      const result = await attemptRenewal(subscriptionId, at);
      expect(result.claimed, `attempt ${n} should be claimed`).toBe(true);
      const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
        where: { subscriptionId, attemptNumber: n },
      });
      if (n < policy.attempts) {
        expect(row.nextAttemptAt, `attempt ${n} should schedule another`).not.toBeNull();
        at = row.nextAttemptAt!;
      } else {
        // The last one schedules nothing: the schedule is exhausted.
        expect(row.nextAttemptAt).toBeNull();
      }
    }

    // And nothing further is attempted, however often the sweep runs.
    const before = charges.length;
    expect((await attemptRenewal(subscriptionId, at)).claimed).toBe(false);
    expect(charges.length).toBe(before);
  });

  it("takes the retry count from configuration rather than a literal", async () => {
    await prisma.setting.create({
      data: {
        key: DUNNING_ATTEMPTS_SETTING_KEY,
        group: "commerce",
        label: DUNNING_ATTEMPTS_SETTING_KEY,
        type: "NUMBER",
        value: 2,
      },
    });
    expect((await dunningPolicy()).attempts).toBe(2);

    outcome = { kind: "soft_decline", reason: "insufficient_funds" };
    await attemptRenewal(subscriptionId, now);
    const first = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId, attemptNumber: 1 },
    });
    await attemptRenewal(subscriptionId, first.nextAttemptAt!);

    expect(await prisma.subscriptionChargeAttempt.count({ where: { subscriptionId } })).toBe(2);
    expect((await attemptRenewal(subscriptionId, now)).claimed).toBe(false);
  });

  // --- AC6: a hard decline is not retried -----------------------------------

  it("does not retry a hard decline, and asks for a new mandate instead", async () => {
    outcome = { kind: "hard_decline", reason: "account_closed" };
    await attemptRenewal(subscriptionId, now);

    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId },
    });
    expect(row.outcome).toBe("HARD_DECLINE");
    // No next attempt at all — retrying a closed account annoys the customer
    // and, on some gateways, costs a fee per try.
    expect(row.nextAttemptAt).toBeNull();

    // Auto-renewal is off and the mandate is detached; the membership itself
    // stands, because the customer paid for the period they are in.
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    expect(sub.autoRenew).toBe(false);
    expect(sub.mandateId).toBeNull();
    expect(sub.status).toBe("ACTIVE");
    expect(
      (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: mandateId } })).status,
    ).toBe("UNUSABLE");
  });

  it("does not retry an authentication challenge off-session either", async () => {
    outcome = { kind: "authentication_required", providerRef: "pi_3ds" };
    await attemptRenewal(subscriptionId, now);

    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId },
    });
    expect(row.outcome).toBe("AUTHENTICATION_REQUIRED");
    // An SCA challenge is not a failure to back off from — the customer is
    // asked to re-authenticate rather than retried at them.
    expect(row.nextAttemptAt).toBeNull();
    // And the mandate survives: the bank wants the customer, not a new card.
    expect(
      (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: mandateId } })).status,
    ).toBe("ACTIVE");
  });

  // --- a GRANTED membership is skipped, not failed --------------------------

  it("skips a membership with no mandate rather than treating it as a failed charge", async () => {
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { autoRenew: false, mandateId: null },
    });

    const result = await attemptRenewal(subscriptionId, now);
    expect(result.claimed).toBe(false);
    expect(charges).toHaveLength(0);
    // Nothing recorded: putting somebody who was GIVEN a membership into
    // dunning for a card they never gave is the failure this guards (D48.4).
    expect(await prisma.subscriptionChargeAttempt.count({ where: { subscriptionId } })).toBe(0);
  });

  // --- the sweep ------------------------------------------------------------

  it("sweeps what is due and reports what it did", async () => {
    const summary = await sweepRenewals(now);
    expect(summary).toMatchObject({ attempted: 1, succeeded: 1, failed: 0 });
    expect(charges).toHaveLength(1);

    // Nothing left to do: the subscription's end date has moved forward.
    expect(await sweepRenewals(now)).toMatchObject({ attempted: 0 });
  });

  it("does not touch a subscription that is not yet due", async () => {
    const before = new Date(endsAt.getTime() - DAY);
    expect(await sweepRenewals(before)).toMatchObject({ attempted: 0 });
    expect(charges).toHaveLength(0);
  });

  /** A subscription's change history, newest last — with its fields. */
  async function historyFor(id: string) {
    return prisma.changeRecord.findMany({
      where: { targetType: "subscription", targetId: id },
      orderBy: { occurredAt: "asc" },
      include: { fields: true },
    });
  }

  // --- #745: the recovery leaves a trace ------------------------------------

  it("🔴 a recovery from grace is recorded, not erased (#745)", async () => {
    // The success path of the grace period destroys its own evidence: renewal
    // sets `graceEndsAt` back to null, and that column was the only record that
    // the member had ever been in grace. What made it hard to see is the
    // asymmetry — `expireSubscription` does NOT clear it, so the LOST half of
    // the population stays readable and a row-only conversion rate returns a
    // confident 0% about the very feature it exists to judge.
    const graceEnds = new Date(now.getTime() + 5 * DAY);
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { graceEndsAt: graceEnds },
    });

    await attemptRenewal(subscriptionId, now);

    // The row still forgets, deliberately — grace is over and the column says so.
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    expect(row.graceEndsAt).toBeNull();

    // The HISTORY remembers, which is what makes the recovery countable. The
    // registry already declared `graceEndsAt: "values"`; this writer just never
    // recorded the transition it was making.
    const recovery = (await historyFor(subscriptionId)).at(-1)!;
    expect(recovery.operation).toBe("UPDATE");
    const grace = recovery.fields.find((f) => f.field === "graceEndsAt");
    expect(grace, "no record that the member was ever in grace").toBeDefined();
    expect(grace!.oldValue).not.toBeNull();
    expect(grace!.newValue).toBeNull();
  });

  it("records a renewal that was never in grace too, with no false recovery", async () => {
    // The other half: a plain on-time renewal must produce a record whose
    // `before.graceEndsAt` is null, or a reader counting recoveries by "the
    // column went from something to nothing" would count every renewal.
    await attemptRenewal(subscriptionId, now);

    const renewal = (await historyFor(subscriptionId)).at(-1)!;
    // No `graceEndsAt` field at all: it did not change, so a reader counting
    // recoveries by "this column went from something to nothing" counts none.
    expect(renewal.fields.map((f) => f.field)).not.toContain("graceEndsAt");
    // And the renewal itself is visible — the end date moved.
    const ends = renewal.fields.find((f) => f.field === "endsAt");
    expect(ends?.oldValue).not.toEqual(ends?.newValue);
  });
});
