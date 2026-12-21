import { cardLabel, formatChargeAmount } from "./member-notices.js";
import { contactAddressOf, contactLabelOf } from "../notifications/contact-address.js";
import { SERVICE_KIND } from "../catalog/product-kind.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { ChargeAttemptOutcome } from "../../generated/prisma/enums.js";
import { logger } from "../../lib/logger.js";
import { notify } from "../notifications/notify.js";
import { chargeMandate } from "./mandate.service.js";
import {
  findCycle,
  issueCycleInvoiceSafely,
  issueMissingCycleInvoices,
  markCycleFailed,
  markCyclePaid,
  openCycle,
} from "./cycle.service.js";
import { resolveRenewalPrice } from "./renewal-price.js";
import { refillQuotaIn } from "./quota.service.js";
import {
  addTerm,
  renewalStart,
  DEFAULT_LAPSE_THRESHOLD_DAYS,
  LAPSE_THRESHOLD_SETTING_KEY,
} from "./term.js";
import { bustEntitlements } from "../../lib/cache/entitlement-cache.js";
import { captureChange } from "../history/capture.js";
import { HistoryTargetType } from "../history/constants.js";
import { extendGraceForRetry, trackedSubscription } from "./subscription.service.js";
import { resolveSettingValue, resolveSettingValues } from "../settings/setting-resolution.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * The recurring charge run (M48 T48.4b).
 *
 * The charge that renews a membership, and — far more often — the charge that
 * fails. A renewal system without a dunning policy does not lose a payment, it
 * loses the customer.
 *
 * ## The attempt is CLAIMED before the money moves
 *
 * 🔴 #573 is the cautionary tale and it is still open: two concurrent refunds
 * both call the provider because the read that decides sits outside the
 * transaction. The same shape here would charge somebody twice.
 *
 * So {@link attemptRenewal} INSERTS the attempt row first, under the unique key
 * `(subscription, period, attemptNumber)`, and only then calls the gateway. A
 * second worker's insert violates that index and it returns without calling
 * anything. The decision to charge and the record that it happened are the same
 * write.
 *
 * The ordering also decides what a crash costs. Claim-then-charge can leave a
 * `PENDING` row for a charge that may or may not have happened — visible, and
 * reconcilable against the gateway. Charge-then-record can leave money taken
 * with no row at all, which is not.
 *
 * ## The gateway call is NOT inside a transaction
 *
 * Deliberately. A database transaction held open across a network call to a
 * payment gateway holds its locks for the gateway's latency, and a gateway that
 * hangs holds them until the pool is exhausted. The claim commits, the charge
 * happens, and the answer is written back — three steps, of which only the
 * first needs to be exclusive.
 */

/** How the dunning schedule is configured, rather than written as literals. */
export const DUNNING_ATTEMPTS_SETTING_KEY = "membership_dunning_attempts";
export const DUNNING_SPACING_SETTING_KEY = "membership_dunning_spacing_days";

/**
 * The default schedule: three further tries, 2, 4 and 7 days after the one
 * before. Counted from the first failure that is day 2, 6 and 13: the last try,
 * and the final message with it, fall inside the default grace of 14 days. The
 * earlier 3, 5 and 7 put the fourth try on day 15, after the member had lapsed.
 *
 * Configuration rather than literals because the right answer is an instance's
 * own — a monthly membership and an annual one want different patience — and
 * because the alternative is somebody editing this constant in a hotfix.
 */
export const DEFAULT_DUNNING_ATTEMPTS = 4;
export const DEFAULT_DUNNING_SPACING_DAYS = [2, 4, 7];

const DAY_MS = 86_400_000;

export interface DunningPolicy {
  /** Total attempts including the first. */
  attempts: number;
  /** Days to wait before attempt 2, 3, … The last value repeats if needed. */
  spacingDays: number[];
}

export async function dunningPolicy(): Promise<DunningPolicy> {
  // Resolved and batched (#731). This reached the settings table through the
  // Prisma client directly, bypassing not only the overlay but the repository
  // too — a shape the issue's own list could not see, because that list was
  // built from repository imports.
  const rows = await resolveSettingValues([
    DUNNING_ATTEMPTS_SETTING_KEY,
    DUNNING_SPACING_SETTING_KEY,
  ]);
  const read = (key: string) => rows.get(key);

  const attemptsValue = read(DUNNING_ATTEMPTS_SETTING_KEY);
  const attempts =
    typeof attemptsValue === "number" && Number.isInteger(attemptsValue) && attemptsValue >= 1
      ? attemptsValue
      : DEFAULT_DUNNING_ATTEMPTS;

  const spacingValue = read(DUNNING_SPACING_SETTING_KEY);
  // A setting holds one scalar, so the schedule is offered as "3,5,7"; a list
  // stored as a list still reads, as it always did.
  const spacingList =
    typeof spacingValue === "string"
      ? spacingValue.split(",").map((part) => Number(part.trim()))
      : spacingValue;
  const spacingDays =
    Array.isArray(spacingList) &&
    spacingList.every((d) => typeof d === "number" && Number.isFinite(d) && d > 0)
      ? spacingList
      : DEFAULT_DUNNING_SPACING_DAYS;

  return { attempts, spacingDays };
}

/** The period an attempt is FOR — the ISO date of the period end being renewed. */
export function periodKeyFor(endsAt: Date): string {
  return endsAt.toISOString().slice(0, 10);
}

export interface RenewalAttemptResult {
  /** False when another worker already holds this attempt — nothing was charged. */
  claimed: boolean;
  outcome?: ChargeAttemptOutcome;
  attemptId?: string;
  /** The new period end, when the renewal succeeded. */
  renewedUntil?: Date;
}

/**
 * How long an attempt may sit PENDING before it is taken for a crash (F-155).
 *
 * The claim commits, the gateway is called, and the answer is written back: a
 * process that died in between leaves a row that is PENDING for ever. A live
 * worker is inside the gateway call for seconds; half an hour is far past any
 * timeout we set, and well inside a day, so nobody waits for a retry.
 */
export const STALE_PENDING_MS = 30 * 60 * 1000;

/**
 * How long an unanswered call is asked again on its own row, with its own key
 * (F-155). A gateway forgets an idempotency key after about a day (Stripe: 24
 * hours), so past this the same key is a NEW charge. Twenty hours leaves the
 * margin of a sweep that runs late.
 */
export const REPLAY_WINDOW_MS = 20 * 60 * 60 * 1000;

/** How long after an error the same call is asked again, inside the window. */
export const ERROR_REASK_MS = 60 * 60 * 1000;

interface ClaimedAttempt {
  attemptId: string;
  attemptNumber: number;
  /** The key the claim is stored under, and the gateway is asked with. */
  idempotencyKey: string;
  /** When the call was first made: the 20 hour window runs from here. */
  attemptedAt: Date;
  amountMinor: number;
  currencyCode: string;
  /** The renewal cycle this try belongs to (F-159). */
  cycleId: string | null;
}

/**
 * Attempt one renewal charge for one subscription.
 *
 * Returns `claimed: false` — having called nothing — when another worker holds
 * the attempt for this period. That is the exactly-once guarantee, and it is
 * the database's rather than this function's.
 *
 * It also finishes what a crash left (F-155): a charge answered SUCCEEDED whose
 * end date never moved is completed, and an attempt that never got an answer is
 * asked again with the SAME key.
 */
export async function attemptRenewal(
  subscriptionId: string,
  at: Date = new Date(),
): Promise<RenewalAttemptResult> {
  const subscription = await prisma.subscription.findUnique({
    where: { id: subscriptionId },
    select: {
      id: true,
      userId: true,
      endsAt: true,
      autoRenew: true,
      mandateId: true,
      orderId: true,
      status: true,
      mandate: { select: { status: true } },
      plan: {
        select: { id: true, key: true, productEntryId: true, termUnit: true, termCount: true },
      },
    },
  });
  if (!subscription?.endsAt) return { claimed: false };

  const periodKey = periodKeyFor(subscription.endsAt);

  // 🔒 A charge that was answered and never applied (F-155). Before every guard
  // below, because the money has already been taken: a member who switched
  // renewal off a moment later is still owed the period they paid for.
  const answered = await prisma.subscriptionChargeAttempt.findFirst({
    where: { subscriptionId, periodKey, outcome: "SUCCEEDED" },
    select: { id: true },
  });
  if (answered) {
    const renewedUntil = await completeRenewal(subscriptionId, answered.id, at);
    return renewedUntil
      ? { claimed: true, outcome: "SUCCEEDED", attemptId: answered.id, renewedUntil }
      : { claimed: false };
  }

  // A GRANTED membership has no mandate, and that is a state to SKIP rather
  // than a failed charge (D48.4). Treating it as a failure would put somebody
  // who was given a membership into dunning for a card they never gave.
  if (!subscription.autoRenew || !subscription.mandateId) return { claimed: false };
  if (subscription.status !== "ACTIVE") return { claimed: false };

  // A card nobody can charge is the same kind of state as no card at all, and
  // was the third of the three surfaces that disagreed about one row (#890):
  // the sweep's own filter matched it, `chargeMandate` then threw
  // `membership.mandate_not_chargeable`, and the customer's `next-charge`
  // screen had been saying nothing was due all along.
  //
  // #890's other two repairs mean no production path can leave this pointer
  // behind any more — a revoke and a hard decline both detach now. This is here
  // because the sweep's WHERE is not the only door: the comment sixty lines
  // below says it, and it is the reason the due-check is repeated here — a
  // redelivered job arrives with an id and no decision.
  //
  // Skipped rather than failed, and WARNED rather than skipped silently: a row
  // in this state is a bug somewhere upstream, and a sweep that quietly passed
  // over it every run would be the same silence this issue is about.
  if (subscription.mandate && subscription.mandate.status !== "ACTIVE") {
    logger.warn(
      { subscriptionId, mandateId: subscription.mandateId, status: subscription.mandate.status },
      "a subscription is set to renew on a mandate that cannot be charged",
    );
    return { claimed: false };
  }

  const policy = await dunningPolicy();

  // 🔒 IS IT ACTUALLY DUE? Checked here and not only in the sweep's query.
  //
  // A redelivered job carries a subscription id, not a decision. Without this,
  // replaying the job that renewed somebody yesterday would find their NEW
  // period — no attempts against it, so nothing to collide with — and charge
  // them a month early. The unique key cannot help: the two attempts are
  // genuinely for different periods.
  //
  // Due means the period has ended, OR a scheduled retry for the current period
  // has come round. The second half matters because a soft-declined renewal
  // leaves `endsAt` in the past, so the first half alone would let every sweep
  // between retries claim a fresh attempt.
  if (subscription.endsAt > at) {
    const retryDue = await prisma.subscriptionChargeAttempt.count({
      where: {
        subscriptionId,
        periodKey,
        outcome: { in: ["SOFT_DECLINE", "ERROR"] },
        nextAttemptAt: { lte: at },
      },
    });
    if (retryDue === 0) return { claimed: false };
  }

  // 🔴 F-156 — the TERM is checked before anything is claimed. A plan edited to
  // a metered one has no term to add, and the renewal below would take the
  // money and leave the end date where it was: a member charged and given
  // nothing. Nothing is charged; the row is logged for somebody to look at.
  if (!subscription.plan.termUnit || !subscription.plan.termCount) {
    logger.error(
      { subscriptionId, plan: subscription.plan.key },
      "cannot renew: the plan has no term to extend by, so nothing was charged",
    );
    return { claimed: false };
  }

  const price = await resolveRenewalPrice({
    userId: subscription.userId,
    productEntryId: subscription.plan.productEntryId,
    firstOrderId: subscription.orderId,
    at,
  });

  // --- claim ---------------------------------------------------------------
  //
  // 🔒 The whole DECISION is inside the lock, not just the insert.
  //
  // An earlier version took the unique index as sufficient and computed the
  // attempt number from an unlocked count. Two workers then read zero and one,
  // claimed attempts 1 and 2, and BOTH charged the card — the second wearing
  // the costume of a retry. The unique key was never violated. That is #573's
  // shape exactly: the read that decides sat outside the transaction, and the
  // constraint downstream could not see the mistake because the two workers
  // were no longer asking for the same row.
  //
  // So the subscription's row lock is taken FIRST, and the count, the
  // is-a-retry-due test and the insert all happen behind it. A second worker
  // blocks, wakes with the first one's attempt already recorded, finds no retry
  // due, and returns without calling anything.
  // What the renewal would add, for the cycle's record: read before the lock.
  const window = renewalStart(subscription.endsAt, at, await lapseThresholdDays());
  const periodEnd = addTerm(
    window.startsAt,
    subscription.plan.termUnit,
    subscription.plan.termCount,
  );

  const claim = await prisma.$transaction(async (tx): Promise<ClaimedAttempt | null> => {
    await tx.$queryRaw`SELECT "id" FROM "subscriptions" WHERE "id" = ${subscriptionId} FOR UPDATE`;

    const prior = await tx.subscriptionChargeAttempt.findMany({
      where: { subscriptionId, periodKey },
      orderBy: { attemptNumber: "desc" },
      take: 1,
    });
    const last = prior[0];

    // 🔒 An attempt nobody answered (F-155): the process died after the claim
    // committed. Asked AGAIN with the same key and the same amount, on the same
    // row, so a gateway that already took the money answers with its first
    // result. Within the stale window it is simply in flight, and is left alone.
    // Past REPLAY_WINDOW_MS the gateway may have forgotten the key, so the same
    // key would be a second charge: the row is closed as never answered and the
    // schedule goes on from there with a key of its own.
    const asReAsked = async (row: NonNullable<typeof last>): Promise<ClaimedAttempt> => {
      // A lease, so a second worker sees the call in flight and leaves it alone:
      // the row stays an ERROR whose next ask is half an hour on, and a process
      // that dies in the call is asked again then. `attemptedAt` stays the
      // window's start.
      await tx.subscriptionChargeAttempt.update({
        where: { id: row.id },
        data: {
          outcome: "ERROR",
          nextAttemptAt: new Date(at.getTime() + STALE_PENDING_MS),
          answeredAt: null,
        },
      });
      return {
        attemptId: row.id,
        attemptNumber: row.attemptNumber,
        idempotencyKey: row.idempotencyKey,
        attemptedAt: row.attemptedAt,
        amountMinor: row.amountMinor,
        currencyCode: row.currencyCode,
        cycleId: row.cycleId ?? (await findCycle(tx, subscriptionId, periodKey))?.id ?? null,
      };
    };
    const withinWindow = (row: NonNullable<typeof last>): boolean =>
      at.getTime() - row.attemptedAt.getTime() < REPLAY_WINDOW_MS;
    const closeAsNeverAnswered = async (row: NonNullable<typeof last>): Promise<void> => {
      logger.error(
        { subscriptionId, attemptId: row.id, attemptedAt: row.attemptedAt, periodKey },
        "a renewal charge was asked of the gateway and never answered, for longer than it remembers the call: check the gateway for a charge before the next attempt",
      );
      await tx.subscriptionChargeAttempt.update({
        where: { id: row.id },
        data: {
          outcome: "ERROR",
          declineReason: "no answer from the gateway",
          nextAttemptAt: null,
          answeredAt: at,
        },
      });
    };

    let afterClose = false;
    if (last?.outcome === "PENDING") {
      if (last.attemptedAt.getTime() > at.getTime() - STALE_PENDING_MS) return null;
      if (withinWindow(last)) return asReAsked(last);
      await closeAsNeverAnswered(last);
      afterClose = true;
    }

    // An ERROR is asked again on its own row, an hour on, until the window ends
    // (F-155): nothing is told to the member and no attempt number is used.
    if (last?.outcome === "ERROR" && !afterClose) {
      const due = last.nextAttemptAt !== null && last.nextAttemptAt <= at;
      if (due && withinWindow(last)) return asReAsked(last);
      if (due) await closeAsNeverAnswered(last);
    }

    const attemptNumber = (last?.attemptNumber ?? 0) + 1;
    if (attemptNumber > policy.attempts) return null;

    // A SECOND attempt is only ever a scheduled retry. Without this, any worker
    // arriving after a successful or in-flight attempt would claim the next
    // number and charge again — which is precisely what the bug above did.
    if (last && !afterClose) {
      const retryDue =
        (last.outcome === "SOFT_DECLINE" || last.outcome === "ERROR") &&
        last.nextAttemptAt !== null &&
        last.nextAttemptAt <= at;
      if (!retryDue) return null;
    }

    const amount = price;
    if (!amount) {
      // A plan whose product has lost its price cannot be renewed, and guessing
      // an amount is the one thing that must never happen on a money path.
      logger.error(
        { subscriptionId, plan: subscription.plan.key },
        "cannot renew: the plan's product has no resolvable price",
      );
      return null;
    }

    // The cycle this period is (F-159): opened by the first try, repriced by a
    // fresh one, and found again by a try that repeats an earlier one.
    const cycle = !price
      ? await findCycle(tx, subscriptionId, periodKey)
      : await openCycle(tx, {
          subscriptionId,
          periodKey,
          periodStart: window.startsAt,
          periodEnd,
          price,
        });

    const idempotencyKey = `sub:${subscriptionId}:period:${periodKey}:attempt:${attemptNumber}`;
    try {
      const created = await tx.subscriptionChargeAttempt.create({
        data: {
          subscriptionId,
          periodKey,
          attemptNumber,
          amountMinor: amount.amountMinor,
          currencyCode: amount.currencyCode,
          mandateId: subscription.mandateId,
          idempotencyKey,
          ...(cycle ? { cycleId: cycle.id } : {}),
          attemptedAt: at,
        },
        select: { id: true },
      });
      return {
        attemptId: created.id,
        attemptNumber,
        idempotencyKey,
        attemptedAt: at,
        amountMinor: amount.amountMinor,
        currencyCode: amount.currencyCode,
        cycleId: cycle?.id ?? null,
      };
    } catch (error) {
      // The index remains the backstop for anything that reaches here without
      // the lock — a path added later, or a second process on another node.
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  });
  if (!claim) return { claimed: false };
  const { attemptId, attemptNumber } = claim;

  // --- charge --------------------------------------------------------------
  //
  // Outside a transaction, on purpose: a transaction held open across a call to
  // a payment gateway holds its locks for the gateway's latency.
  let outcome: ChargeAttemptOutcome;
  let providerRef: string | null = null;
  let declineReason: string | null = null;
  try {
    const answer = await chargeMandate(
      subscription.mandateId,
      {
        amountMinor: claim.amountMinor,
        currencyCode: claim.currencyCode,
        reference: claim.idempotencyKey,
        // The SAME key every time this row is asked (F-155), so a gateway that
        // has already seen it returns its first answer rather than charging again.
        idempotencyKey: claim.idempotencyKey,
      },
      { subscriptionId, periodKey },
    );
    switch (answer.kind) {
      case "succeeded":
        outcome = "SUCCEEDED";
        providerRef = answer.providerRef;
        break;
      case "soft_decline":
        outcome = "SOFT_DECLINE";
        providerRef = answer.providerRef ?? null;
        declineReason = answer.reason;
        break;
      case "hard_decline":
        outcome = "HARD_DECLINE";
        providerRef = answer.providerRef ?? null;
        declineReason = answer.reason;
        break;
      case "authentication_required":
        outcome = "AUTHENTICATION_REQUIRED";
        providerRef = answer.providerRef;
        break;
    }
  } catch (error) {
    // The CALL failed, not the payment. Recorded as its own outcome and
    // treated as soft: a timeout tells us nothing about the card, and refusing
    // to retry would lose a customer over our own network.
    outcome = "ERROR";
    declineReason = error instanceof Error ? error.message.slice(0, 200) : "gateway error";
  }

  // --- record, and act on the answer ---------------------------------------
  // An error inside the window is asked again, on the same row, in an hour, and
  // nobody is told: it is our network, not their card (F-155).
  const reAskedAt = new Date(at.getTime() + ERROR_REASK_MS);
  const silentReAsk =
    outcome === "ERROR" && reAskedAt.getTime() - claim.attemptedAt.getTime() < REPLAY_WINDOW_MS;
  const nextAttemptAt = silentReAsk
    ? reAskedAt
    : (outcome === "SOFT_DECLINE" || outcome === "ERROR") && attemptNumber < policy.attempts
      ? new Date(
          at.getTime() +
            (policy.spacingDays[attemptNumber - 1] ??
              policy.spacingDays[policy.spacingDays.length - 1] ??
              1) *
              DAY_MS,
        )
      : null;

  if (outcome !== "SUCCEEDED") {
    await prisma.subscriptionChargeAttempt.update({
      where: { id: attemptId },
      data: { outcome, providerRef, declineReason, nextAttemptAt, answeredAt: new Date() },
    });
    // A schedule longer than the grace is not cut short (F-157): the grace lasts
    // until the last try the schedule makes.
    if (nextAttemptAt) await extendGraceForRetry(subscriptionId, nextAttemptAt);
    // Nothing more will be tried: the cycle failed (F-159).
    if (!nextAttemptAt && claim.cycleId) await markCycleFailed(claim.cycleId);
    if (silentReAsk) return { claimed: true, outcome, attemptId };

    // A hard decline stops auto-renewal immediately — `chargeMandate` already
    // marked the mandate unusable and detached it from its subscriptions. A
    // soft decline leaves everything standing; the schedule decides.
    //
    // ONCE PER ATTEMPT, not once per job (AC4). The attempt row is claimed
    // exactly once under a unique key, and this branch runs only for the worker
    // that claimed it — so the customer hears about each try and not about each
    // delivery of the job that made it.
    await notifyRenewal(
      subscriptionId,
      nextAttemptAt ? "membership.charge_failed" : "membership.charge_failed_final",
      {
        nextAttemptAt: isoDay(nextAttemptAt),
        reason: declineReason ?? "",
      },
      // The amount reads as money, in the member's language (F-525).
      { amountMinor: claim.amountMinor, currencyCode: claim.currencyCode },
    );
    return { claimed: true, outcome, attemptId };
  }

  // --- renewed -------------------------------------------------------------
  //
  // 🔒 The answer and the new end date are ONE transaction (F-155). Written
  // apart, a crash between them left money taken, the attempt SUCCEEDED and the
  // end where it was — and the attempt blocked every further try for the period.
  const renewedUntil = await completeRenewal(subscriptionId, attemptId, at, {
    providerRef,
    declineReason,
  });
  return renewedUntil
    ? { claimed: true, outcome, attemptId, renewedUntil }
    : { claimed: true, outcome, attemptId };
}

/**
 * Apply a charge that was answered SUCCEEDED: record it, and move the end.
 *
 * One transaction under the subscription's row lock, so the attempt is never
 * SUCCEEDED while the end stands where it was — and, called again for such an
 * attempt, finishes the job without charging anything. Returns the new end, or
 * null when it was already applied.
 */
async function completeRenewal(
  subscriptionId: string,
  attemptId: string,
  at: Date,
  answer?: { providerRef: string | null; declineReason: string | null },
): Promise<Date | null> {
  // Read BEFORE the transaction: a failure here must leave nothing half written.
  const lapseDays = await lapseThresholdDays();

  const done = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "subscriptions" WHERE "id" = ${subscriptionId} FOR UPDATE`;
    const attempt = await tx.subscriptionChargeAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    });
    const before = await tx.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      include: { plan: { select: { key: true, termUnit: true, termCount: true } } },
    });
    // Already applied is the CYCLE's answer, not the end date's (F-155): a member
    // who buys the same plan again while the charge is in flight moves the end
    // too, and then the money is taken and nothing is given. A paid cycle is
    // applied; any other is extended from the CURRENT end. An attempt from
    // before cycles were recorded has only the period key to go by.
    const cycleRow = attempt.cycleId
      ? await tx.subscriptionCycle.findUnique({
          where: { id: attempt.cycleId },
          select: { status: true },
        })
      : null;
    const applied = cycleRow
      ? cycleRow.status === "PAID"
      : !before.endsAt || periodKeyFor(before.endsAt) !== attempt.periodKey;
    if (applied || !before.endsAt) {
      if (answer) {
        await tx.subscriptionChargeAttempt.update({
          where: { id: attemptId },
          data: { outcome: "SUCCEEDED", ...answer, nextAttemptAt: null, answeredAt: new Date() },
        });
      }
      return null;
    }
    if (answer) {
      await tx.subscriptionChargeAttempt.update({
        where: { id: attemptId },
        data: { outcome: "SUCCEEDED", ...answer, nextAttemptAt: null, answeredAt: new Date() },
      });
    }
    if (!before.plan.termUnit || !before.plan.termCount) {
      // The money moved and the plan lost its term in the meantime. The answer
      // is recorded above and the sweep comes back to it, loudly.
      logger.error(
        { subscriptionId, plan: before.plan.key },
        "a renewal was charged and its plan has no term to extend by: nobody was given the period",
      );
      return null;
    }

    // D48.3: the new end date extends from the ORIGINAL end, never from today.
    // Charging on the renewal date while extending from it would give away a free
    // period on every cycle, and the incentive would be to always renew late.
    //
    // …and the exception D48.3 carries: a lapse long enough that the original end
    // is far in the past would sell somebody a period that is already over, so
    // beyond a configurable threshold the membership restarts from today.
    const window = renewalStart(before.endsAt, at, lapseDays);
    const renewedUntil = addTerm(window.startsAt, before.plan.termUnit, before.plan.termCount);

    // 🔴 Captured, because this write DESTROYS the evidence of a recovery (#745).
    //
    // `graceEndsAt: null` is the success path of the grace period — a member
    // lapsed, then paid — and it was the only record that they had ever been in
    // grace at all. Clearing it silently made the one outcome anybody wants to
    // count the one outcome nothing could see. The registry already declares
    // `graceEndsAt: "values"` on `Subscription`, so this needed no column: the
    // transition was tracked, this one writer just never recorded it.
    const renewed = await tx.subscription.update({
      where: { id: subscriptionId },
      data: {
        endsAt: renewedUntil,
        // A restart moves the START too, so the row says what was actually sold
        // rather than claiming an unbroken term it did not have.
        ...(window.restarted ? { startsAt: window.startsAt } : {}),
        graceEndsAt: null,
        paidAt: new Date(),
      },
    });
    await captureChange(tx, HistoryTargetType.Subscription, {
      before: trackedSubscription(before),
      after: trackedSubscription(renewed),
    });
    // The cycle is paid in the same transaction (F-159): for the period that
    // was actually added, which a restart after a long lapse moves.
    const cycle = attempt.cycleId
      ? { id: attempt.cycleId }
      : await ensureCycleFor(tx, before, attempt);
    await markCyclePaid(tx, cycle.id, {
      at,
      periodStart: window.startsAt,
      periodEnd: renewedUntil,
    });
    // The new period's allowance (F-160), in the same transaction and with its
    // ledger row.
    await refillQuotaIn(tx, {
      subscriptionId,
      reason: "renewal: the allowance of the new period",
      idempotencyKey: `renewal:${attempt.idempotencyKey}`,
    });
    return { renewedUntil, userId: before.userId, cycleId: cycle.id };
  });
  if (!done) return null;

  await bustEntitlements(done.userId);
  // The paper comes after the money and can never undo it (F-159).
  await issueCycleInvoiceSafely(done.cycleId);
  // The new END DATE is the fact a member renewing late most wants confirmed:
  // D48.3 extends from the original end, and a customer who does not see that
  // stated assumes they lost the days.
  await notifyRenewal(subscriptionId, "membership.renewed", {});
  return done.renewedUntil;
}

/**
 * The cycle of an attempt made before cycles were recorded, opened from what
 * the attempt itself says: the amount, with no tax split to give.
 */
async function ensureCycleFor(
  tx: Prisma.TransactionClient,
  subscription: { id: string; endsAt: Date | null },
  attempt: { id: string; periodKey: string; amountMinor: number; currencyCode: string },
): Promise<{ id: string }> {
  const found = await findCycle(tx, subscription.id, attempt.periodKey);
  const cycle =
    found ??
    (await openCycle(tx, {
      subscriptionId: subscription.id,
      periodKey: attempt.periodKey,
      periodStart: subscription.endsAt ?? new Date(),
      periodEnd: subscription.endsAt ?? new Date(),
      price: {
        amountMinor: attempt.amountMinor,
        netMinor: attempt.amountMinor,
        taxMinor: 0,
        currencyCode: attempt.currencyCode,
        basis: {
          rulesSnapshot: null,
          taxBreakdown: [],
          lineTitle: "Membership",
          lineKind: SERVICE_KIND.key,
          taxClassKey: null,
        },
      },
    }));
  await tx.subscriptionChargeAttempt.update({
    where: { id: attempt.id },
    data: { cycleId: cycle.id },
  });
  return cycle;
}

/**
 * The sweep: every subscription due for renewal or due for a retry.
 *
 * Bounded per run and ordered oldest-first, on the lifecycle sweep's shape.
 * Attempts are made one at a time rather than concurrently — this is the money
 * path, and a burst of gateway calls from one worker is how a rate limit turns
 * a renewal run into a dunning run.
 */
export async function sweepRenewals(
  at: Date = new Date(),
  pageSize = 100,
): Promise<{ attempted: number; succeeded: number; failed: number }> {
  const summary = { attempted: 0, succeeded: 0, failed: 0 };

  // Due for a FIRST attempt: auto-renewing, active, and at or past its end.
  const due = await prisma.subscription.findMany({
    where: { autoRenew: true, status: "ACTIVE", mandateId: { not: null }, endsAt: { lte: at } },
    select: { id: true },
    orderBy: { endsAt: "asc" },
    take: pageSize,
  });

  // Due for a RETRY: a soft decline whose next attempt has come round.
  const retries = await prisma.subscriptionChargeAttempt.findMany({
    where: { outcome: { in: ["SOFT_DECLINE", "ERROR"] }, nextAttemptAt: { lte: at } },
    select: { subscriptionId: true },
    orderBy: { nextAttemptAt: "asc" },
    take: pageSize,
  });

  // A charge that was answered SUCCEEDED and never applied (F-155): the period
  // key it was for is still the one the subscription's end names.
  // Asked of the cycle: not paid. The period key is only the question for an
  // attempt with no cycle, because a purchase that moved the end changes it.
  const unapplied = await prisma.$queryRaw<{ subscription_id: string; attempt_id: string }[]>`
    SELECT a."subscription_id", a."id" AS "attempt_id"
      FROM "subscription_charge_attempts" a
      JOIN "subscriptions" s ON s."id" = a."subscription_id"
      LEFT JOIN "subscription_cycles" c ON c."id" = a."cycle_id"
     WHERE a."outcome" = 'SUCCEEDED'
       AND s."status" = 'ACTIVE'
       AND (
         (c."id" IS NOT NULL AND c."status" <> 'PAID')
         OR (c."id" IS NULL AND a."period_key" = to_char(s."ends_at", 'YYYY-MM-DD'))
       )
     LIMIT ${pageSize}
  `;
  for (const row of unapplied) {
    const renewedUntil = await completeRenewal(row.subscription_id, row.attempt_id, at);
    if (!renewedUntil) continue;
    summary.attempted += 1;
    summary.succeeded += 1;
  }

  const ids = [...new Set([...due.map((d) => d.id), ...retries.map((r) => r.subscriptionId)])];
  for (const id of ids) {
    const result = await attemptRenewal(id, at);
    if (!result.claimed) continue;
    summary.attempted += 1;
    if (result.outcome === "SUCCEEDED") summary.succeeded += 1;
    else summary.failed += 1;
  }
  // Paid cycles whose invoice could not be issued at the time (F-159).
  await issueMissingCycleInvoices(pageSize);
  // The members whose card is about to be charged hear of it first (F-234).
  await announceUpcomingCharges(at, pageSize);
  return summary;
}

/** Days ahead of a renewal's charge that the member is told, and the setting that moves it. */
export const CHARGE_NOTICE_SETTING_KEY = "membership_charge_notice_days";
export const DEFAULT_CHARGE_NOTICE_DAYS = 3;

const chargeNoticeKey = (subscriptionId: string, endsAt: Date): string =>
  `membership.charge_upcoming-${subscriptionId}-${periodKeyFor(endsAt)}`;

/**
 * The notice keys of these memberships that a delivery already carries. A
 * delivery's key is `<event>:<audience>:<kind>:<recipient>:<locale>:<ours>`, so
 * ours is its last part; only recent deliveries are looked at, by the real
 * clock, because a notice is never older than its lead time.
 */
async function toldForPeriod(
  rows: readonly { id: string; endsAt: Date | null }[],
): Promise<Set<string>> {
  const keys = rows.flatMap((row) => (row.endsAt ? [chargeNoticeKey(row.id, row.endsAt)] : []));
  if (keys.length === 0) return new Set();
  const lead = (await resolveSettingValue(CHARGE_NOTICE_SETTING_KEY)) as unknown;
  const days = typeof lead === "number" && lead >= 0 ? lead : DEFAULT_CHARGE_NOTICE_DAYS;
  const deliveries = await prisma.notificationDelivery.findMany({
    where: {
      eventKey: "membership.charge_upcoming",
      createdAt: { gte: new Date(Date.now() - (days + 2) * 86_400_000) },
      OR: keys.map((key) => ({ dedupeKey: { endsWith: `:${key}` } })),
    },
    select: { dedupeKey: true },
  });
  const told = new Set<string>();
  for (const delivery of deliveries) {
    const ours = delivery.dedupeKey?.split(":").pop();
    if (ours) told.add(ours);
  }
  return told;
}

/**
 * `membership.charge_upcoming`, sent from the sweep (F-234).
 *
 * For every membership that renews itself on a card that can be charged and
 * whose end falls inside the lead time. A charge a member did not see coming is
 * the one that becomes a chargeback. Once per period: the dedupe key is the
 * subscription and the end being renewed, so the hourly sweep that finds the
 * same membership again says nothing more, and the renewal after this one has a
 * key of its own. The amount is the one the renewal will take, from the same
 * pricing, and reads as money in the member's language.
 */
async function announceUpcomingCharges(at: Date, pageSize: number): Promise<void> {
  try {
    const lead = await resolveSettingValue(CHARGE_NOTICE_SETTING_KEY);
    const days =
      typeof lead === "number" && Number.isInteger(lead) && lead >= 0
        ? lead
        : DEFAULT_CHARGE_NOTICE_DAYS;
    const where = {
      autoRenew: true,
      status: "ACTIVE" as const,
      mandate: { is: { status: "ACTIVE" as const } },
      endsAt: { gt: at, lte: new Date(at.getTime() + days * 86_400_000) },
    };
    // Every member in the lead time, a page at a time by a cursor: a day with
    // more of them than a page must not leave the later ones untold (F-234).
    let cursor: string | undefined;
    for (;;) {
      const upcoming = await prisma.subscription.findMany({
        where,
        select: {
          id: true,
          userId: true,
          endsAt: true,
          orderId: true,
          plan: { select: { name: true, productEntryId: true } },
          mandate: { select: { displayBrand: true, displayLast4: true } },
          user: { select: { email: true, phone: true, firstName: true, locale: true } },
        },
        orderBy: [{ endsAt: "asc" }, { id: "asc" }],
        take: pageSize,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (upcoming.length === 0) break;
      cursor = upcoming[upcoming.length - 1]!.id;

      // Who was told for this period already is read from the deliveries, so
      // the hourly sweep does not price a member it has nothing to say to.
      const told = await toldForPeriod(upcoming);
      for (const row of upcoming) {
        if (!row.endsAt || !row.mandate) continue;
        const key = chargeNoticeKey(row.id, row.endsAt);
        if (told.has(key)) continue;
        const price = await resolveRenewalPrice({
          userId: row.userId,
          productEntryId: row.plan.productEntryId,
          firstOrderId: row.orderId,
          at,
        });
        // Nothing to announce when no price can be worked out: a notice without
        // an amount is worse than none, and the renewal itself will say why.
        if (!price) continue;
        await notify(
          "membership.charge_upcoming",
          {
            firstName: row.user.firstName ?? "",
            planName: row.plan.name,
            amount: await formatChargeAmount(
              price.amountMinor,
              price.currencyCode,
              row.user.locale,
            ),
            chargeAt: isoDay(row.endsAt),
            card: cardLabel(row.mandate),
          },
          { user: contactAddressOf(row.user), dedupeKey: key },
        );
      }
      if (upcoming.length < pageSize) break;
    }
  } catch (error) {
    // A notice that failed must not stop the charges that follow it.
    logger.warn({ error }, "the upcoming-charge notices failed");
  }
}

/** The lapse threshold an instance configures, or the documented default. */
export async function lapseThresholdDays(): Promise<number> {
  const value = await resolveSettingValue(LAPSE_THRESHOLD_SETTING_KEY);
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : DEFAULT_LAPSE_THRESHOLD_DAYS;
}

const isoDay = (at: Date | null): string => (at ? at.toISOString().slice(0, 10) : "");

/**
 * Tell the holder what happened to a renewal charge (T48.4b AC4, T48.3c).
 *
 * A SUCCESSFUL charge sends `membership.renewed` and nothing else — the
 * breakdown's explicit non-event is a second "we took your money" message
 * beyond the invoice it already produces. A member who chose automatic renewal
 * did so to stop hearing about it.
 *
 * Failures are swallowed for the reason the lifecycle's are: a notification
 * that failed must not undo a charge that succeeded.
 */
async function notifyRenewal(
  subscriptionId: string,
  eventKey: string,
  extra: Record<string, string>,
  money?: { amountMinor: number; currencyCode: string },
): Promise<void> {
  try {
    const row = await prisma.subscription.findUnique({
      where: { id: subscriptionId },
      select: {
        endsAt: true,
        graceEndsAt: true,
        user: { select: { email: true, phone: true, firstName: true, locale: true } },
        plan: { select: { name: true } },
      },
    });
    if (!row) return;
    await notify(
      eventKey,
      {
        firstName: row.user.firstName ?? "",
        planName: row.plan.name,
        endsAt: isoDay(row.endsAt),
        graceEndsAt: isoDay(row.graceEndsAt),
        ...(money
          ? {
              amount: await formatChargeAmount(
                money.amountMinor,
                money.currencyCode,
                row.user.locale,
              ),
            }
          : {}),
        ...extra,
      },
      { user: contactAddressOf(row.user) },
    );
    // Ops hears about the FINAL failure only. A soft decline that will retry is
    // not something anybody should be paged about.
    if (eventKey === "membership.charge_failed_final") {
      await notify("membership.renewal_failed.ops", {
        planName: row.plan.name,
        customerEmail: contactLabelOf(row.user),
        reason: extra.reason ?? "",
      });
    }
  } catch (error) {
    logger.warn({ subscriptionId, eventKey, error }, "renewal notification failed");
  }
}
