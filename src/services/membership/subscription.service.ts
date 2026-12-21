import { contactAddressOf } from "../notifications/contact-address.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { SubscriptionStatus, SubscriptionSource } from "../../generated/prisma/enums.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { recordTrial } from "./trial.service.js";
import { captureChange } from "../history/capture.js";
import { HistoryTargetType } from "../history/constants.js";
import { addTerm } from "./term.js";
import { bustEntitlements } from "../../lib/cache/entitlement-cache.js";
import { notify } from "../notifications/notify.js";
import { logger } from "../../lib/logger.js";
import { applyCustomerGroup, removeCustomerGroup } from "./grant.service.js";
import { notifyMandateChanged } from "./member-notices.js";
import { resolveRenewalPrice } from "./renewal-price.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { isUniqueViolationOn, isUniqueViolationOnAll } from "../../database/unique-violation.js";

/**
 * What a customer holds, and how it moves (M48 T48.1b).
 *
 * ## The constraint is the database's, and this file only explains it
 *
 * "At most one active subscription per plan category" is a PARTIAL UNIQUE
 * INDEX (see the migration). Everything here that looks like enforcement is
 * really error presentation: {@link activate} catches the unique violation and
 * turns it into a keyed 409, because a customer who already has a membership
 * deserves a sentence rather than a stack trace.
 *
 * It is worth being explicit that this ordering is deliberate and not an
 * optimisation. A service-level "count the active ones, then insert" reads
 * zero in both of two concurrent purchases and writes twice, and the customer
 * ends up holding two memberships designed to exclude each other. The check
 * before the write exists to produce the message; the index is what makes the
 * statement true.
 *
 * ## Grace is a position in time, not a status
 *
 * There are five statuses and grace is not among them. A subscription in grace
 * is `ACTIVE` with `now` past its `endsAt` and not yet past its `graceEndsAt`.
 * {@link describeSubscription} derives it, so nothing downstream has to
 * remember the rule — and the status set stays closed, which is what makes it
 * safe for a query to enumerate.
 */

/** Everything a caller may know about a subscription without holding it. */
export interface SubscriptionView {
  id: string;
  planId: string;
  planKey: string;
  planName: string;
  planCategoryId: string;
  status: SubscriptionStatus;
  /** Derived, not stored — see the file header. */
  inGrace: boolean;
  startsAt: Date;
  endsAt: Date | null;
  graceEndsAt: Date | null;
  paidAt: Date | null;
  source: SubscriptionSource;
  /**
   * \u{1F534} Surfaced because a write endpoint has to report what it wrote (#889).
   *
   * `POST /me/memberships/{id}/auto-renew` exists to set exactly one flag, and
   * once the 500 was repaired it answered 200 with a body that could not say
   * whether the flag was on. That is the same harm the 500 caused \u2014 a customer
   * with no way to tell what happened \u2014 one step quieter, and it was found by
   * the repair's own test asking for the new value.
   *
   * The card is deliberately NOT here: `mandateId` is a pointer to a credential
   * and `GET /me/payment-cards` is where a customer looks at their cards.
   */
  autoRenew: boolean;
  orderId: string | null;
  cancelledAt: Date | null;
  entitlements: string[];
  createdAt: Date;
  /**
   * The renewal history, newest last (F-159): one entry per cycle with its
   * period, amount, status, the number of its invoice and the state and date of
   * each attempt. Present on a single read and on an operator's list of one
   * customer's memberships; absent from the lists that would need one query
   * more per row.
   */
  renewals?: RenewalView[];
}

export interface RenewalView {
  cycleNumber: number;
  periodStart: Date;
  periodEnd: Date;
  amountMinor: number;
  netMinor: number;
  taxMinor: number;
  currencyCode: string;
  status: "OPEN" | "PAID" | "FAILED";
  paidAt: Date | null;
  /** Null until the invoice is issued. */
  documentNumber: string | null;
  /** The state and the date of each try. The provider's own reference is never here. */
  attempts: {
    attemptNumber: number;
    outcome: string;
    attemptedAt: Date;
    answeredAt: Date | null;
  }[];
}

/** The renewal history of these subscriptions, in one read, by subscription id. */
export async function renewalsOf(
  subscriptionIds: readonly string[],
): Promise<Map<string, RenewalView[]>> {
  const out = new Map<string, RenewalView[]>(subscriptionIds.map((id) => [id, []]));
  if (subscriptionIds.length === 0) return out;
  const rows = await prisma.subscriptionCycle.findMany({
    where: { subscriptionId: { in: [...subscriptionIds] } },
    orderBy: [{ subscriptionId: "asc" }, { cycleNumber: "asc" }],
    include: {
      document: { select: { documentNumber: true } },
      attempts: {
        orderBy: { attemptNumber: "asc" },
        select: { attemptNumber: true, outcome: true, attemptedAt: true, answeredAt: true },
      },
    },
  });
  for (const row of rows) {
    out.get(row.subscriptionId)!.push({
      cycleNumber: row.cycleNumber,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      amountMinor: row.grossMinor,
      netMinor: row.netMinor,
      taxMinor: row.taxMinor,
      currencyCode: row.currencyCode,
      status: row.status,
      paidAt: row.paidAt,
      documentNumber: row.document?.documentNumber ?? null,
      attempts: row.attempts,
    });
  }
  return out;
}

type SubscriptionRow = Prisma.SubscriptionGetPayload<{
  include: { plan: { select: { key: true; name: true; entitlements: true } } };
}>;

const SUBSCRIPTION_INCLUDE = {
  plan: { select: { key: true, name: true, entitlements: true, customerGroupId: true } },
} as const;

/**
 * Is this subscription inside its grace period right now?
 *
 * Exported because T48.2b's gate asks the same question of a subscription it
 * has already loaded, and a second implementation of a two-date comparison is
 * how two surfaces come to disagree about whether somebody still has access.
 */
export function isInGrace(
  row: { status: SubscriptionStatus; endsAt: Date | null; graceEndsAt: Date | null },
  at: Date = new Date(),
): boolean {
  if (row.status !== "ACTIVE") return false;
  if (!row.endsAt || !row.graceEndsAt) return false;
  return at > row.endsAt && at <= row.graceEndsAt;
}

export function describeSubscription(
  row: SubscriptionRow,
  at: Date = new Date(),
): SubscriptionView {
  return {
    id: row.id,
    planId: row.planId,
    planKey: row.plan.key,
    planName: row.plan.name,
    planCategoryId: row.planCategoryId,
    status: row.status,
    inGrace: isInGrace(row, at),
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    graceEndsAt: row.graceEndsAt,
    paidAt: row.paidAt,
    source: row.source,
    autoRenew: row.autoRenew,
    orderId: row.orderId,
    cancelledAt: row.cancelledAt,
    entitlements: row.plan.entitlements,
    createdAt: row.createdAt,
  };
}

/**
 * The fields the change history tracks — see `history/registry.ts`.
 *
 * Exported since #745, because `renewal.service.ts` writes this row too and was
 * doing it without a record. A second projection there would be a second thing
 * to update when the registry gains a field, and the registry's whole point is
 * that the tracked set is declared once.
 */
export function trackedSubscription(row: {
  id: string;
  status: SubscriptionStatus;
  startsAt: Date;
  endsAt: Date | null;
  paidAt: Date | null;
  graceEndsAt: Date | null;
  cancelledAt: Date | null;
  planId: string;
}): Record<string, unknown> {
  return {
    id: row.id,
    status: row.status,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    paidAt: row.paidAt,
    graceEndsAt: row.graceEndsAt,
    cancelledAt: row.cancelledAt,
    planId: row.planId,
  };
}

/** Either the ambient client or a transaction the caller is already inside. */
export type MembershipClient = Prisma.TransactionClient | typeof prisma;

export interface CreateSubscriptionInput {
  userId: string;
  planId: string;
  source: SubscriptionSource;
  /** Required when `source` is GRANTED — the database refuses it otherwise. */
  grantReason?: string;
  grantedById?: string;
  orderId?: string;
  /** Defaults to now. A purchase paid on Friday for a term starting Monday passes it. */
  startsAt?: Date;
  /** Overrides the plan's term — a grant for a fixed period (T48.1d). */
  endsAt?: Date | null;
}

/**
 * Create a subscription and make it active, in one transaction.
 *
 * The unique violation is translated rather than propagated: `P2002` on the
 * partial index means this customer already holds an active membership in this
 * category, which is a 409 with a message, not a 500.
 */
export async function activate(
  input: CreateSubscriptionInput,
  at: Date = new Date(),
  client?: MembershipClient,
): Promise<{ subscription: SubscriptionView }> {
  // Inside a caller's transaction when one is given, and opening its own
  // otherwise. The workflow effect (T48.1c) MUST pass its transaction: an
  // activation that committed separately from the order becoming paid would
  // leave a membership behind when the settlement rolled back — access granted
  // for a payment that did not happen.
  if (client) return activateIn(client, input, at);
  return prisma.$transaction((tx) => activateIn(tx, input, at));
}

async function activateIn(
  tx: MembershipClient,
  input: CreateSubscriptionInput,
  at: Date,
): Promise<{ subscription: SubscriptionView }> {
  const plan = await tx.membershipPlan.findUnique({
    where: { id: input.planId },
    select: {
      id: true,
      categoryId: true,
      active: true,
      volumeType: true,
      termUnit: true,
      termCount: true,
      quotaAmount: true,
      customerGroupId: true,
      trialOffered: true,
    },
  });
  if (!plan) throw new NotFoundError({ messageKey: "membership.plan_not_found" });
  // An inactive plan is withdrawn. It keeps serving the subscriptions already
  // on it and takes no new ones — including a grant, because "withdrawn" that
  // an operator can still hand out is not withdrawn.
  if (!plan.active) throw new ConflictError({ messageKey: "membership.plan_inactive" });
  if (input.source === "GRANTED" && !input.grantReason?.trim()) {
    throw new ValidationError({ reason: "membership.grant_reason_required" });
  }

  const startsAt = input.startsAt ?? at;
  // A pure QUOTA plan has no end date at all; it ends when the allowance runs
  // out (T48.3a). Everything else takes its term from the plan.
  const endsAt =
    input.endsAt !== undefined
      ? input.endsAt
      : plan.termUnit && plan.termCount
        ? addTerm(startsAt, plan.termUnit, plan.termCount)
        : null;

  try {
    const row = await tx.subscription.create({
      data: {
        userId: input.userId,
        planId: plan.id,
        // Denormalised from the plan, never taken from the caller: an id a
        // caller could supply would let a subscription be filed under a
        // category its plan is not in, and the exclusivity rule would then be
        // enforced against the wrong family.
        planCategoryId: plan.categoryId,
        status: "ACTIVE",
        startsAt,
        endsAt,
        // The allowance is written down at activation rather than inferred
        // later from a null. A metered subscription whose remaining figure has
        // never been set is indistinguishable from one that has spent nothing,
        // and the reconciler cannot tell them apart either.
        quotaRemaining: plan.quotaAmount,
        source: input.source,
        ...(input.orderId ? { orderId: input.orderId } : {}),
        ...(input.grantReason ? { grantReason: input.grantReason.trim() } : {}),
        ...(input.grantedById ? { grantedById: input.grantedById } : {}),
      },
      include: SUBSCRIPTION_INCLUDE,
    });
    await captureChange(tx, HistoryTargetType.Subscription, {
      before: null,
      after: trackedSubscription(row),
    });
    // AC3: a cached authorisation decision that outlives a change is the whole
    // risk this cache carries, so EVERY state change busts it — including the
    // one that GRANTS access, or a customer who just bought a membership would
    // be told for up to a minute that they have not.
    // The plan's customer group, if it confers one (T48.1d AC2). Applied on
    // EVERY activation, not only a grant: a purchased membership reaches the
    // price engine the same way a given one does, and a mapping that worked for
    // one path and not the other would be the second mechanism T48.1d exists to
    // avoid.
    await applyCustomerGroup(tx, input.userId, plan.customerGroupId);
    // M63 T63.4 — a trial is recorded in the SAME transaction as the
    // subscription it belongs to. A subscription sold at the trial price with
    // no trial row is a second free term waiting to be taken, and the write
    // that would create it is the one that just succeeded.
    //
    // Recorded for every purchase on a trial-offering plan, not only the ones
    // somebody paid a promotional price for. Whether the price WAS promotional
    // is the catalogue's question, answered by campaigns and price lists;
    // whether this person has now had their one first term is this table's,
    // and answering it from a price would make eligibility depend on what a
    // campaign happened to be doing that week.
    //
    // A GRANT is not a trial: an operator handing somebody a membership is not
    // that person taking an offer, and burning their one trial on a goodwill
    // grant would be a refusal they could never explain.
    if (plan.trialOffered && input.source !== "GRANTED") {
      await recordTrial(tx, { userId: input.userId, planId: plan.id, subscriptionId: row.id });
    }
    await bustEntitlements(input.userId);
    return { subscription: describeSubscription(row, at) };
  } catch (error) {
    if (isOneActivePerCategoryViolation(error)) {
      throw new ConflictError({ messageKey: "membership.already_active_in_category" });
    }
    throw error;
  }
}

/** The index whose violation means "you already have one of these". */
export const ONE_ACTIVE_PER_CATEGORY_INDEX = "subscriptions_one_active_per_category_idx";

/**
 * The partial unique index's violation, and nothing else.
 *
 * Identified by the CONSTRAINT rather than by the error code alone.
 * `subscriptions` will acquire other unique indexes, and a handler that turned
 * every P2002 on this table into "you already have a membership" would one day
 * say that about something else entirely.
 *
 * 🔴 **It was called `isUniqueViolation` until W3.1**, which is the generic
 * name for the generic question, on a body that answers a specific one. The
 * paragraph above was already warning about the confusion the name invites, and
 * de-duplicating the twenty-six copies would have made it come true — the
 * shared predicate would have been substituted here and this handler would have
 * started claiming a duplicate membership for any unique index on the table.
 * The name now says what the body does.
 *
 * The three shapes are the shared helper's problem now
 * (`src/database/unique-violation.ts`): the driver decides which one arrives,
 * and none of them is part of a contract we control. What stays here is the
 * part only this module knows — WHICH index, and that the column pair
 * identifies it because no other constraint on this table spans exactly
 * `(user_id, plan_category_id)`.
 */
function isOneActivePerCategoryViolation(error: unknown): boolean {
  if (isUniqueViolationOn(error, ONE_ACTIVE_PER_CATEGORY_INDEX)) return true;
  if (isUniqueViolationOn(error, "one_active_per_category")) return true;
  return isUniqueViolationOnAll(error, ["user_id", "plan_category_id"]);
}

/** Move a subscription to a new status, recording the transition. */
export async function transition(
  id: string,
  next: SubscriptionStatus,
  patch: Prisma.SubscriptionUpdateInput = {},
  client: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<SubscriptionView> {
  const before = await client.subscription.findUnique({
    where: { id },
    include: SUBSCRIPTION_INCLUDE,
  });
  if (!before) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });

  // The status it was read in is in the WHERE (#1082). Two concurrent
  // transitions both passed the existence check and both wrote, so the second
  // moved a subscription out of a status it was no longer in — and
  // `captureChange` below then recorded a `before` that had already been
  // replaced, which is the account history a dispute is read from.
  //
  // Keyed on the status READ rather than on a list of legal ones: this function
  // is the state machine's write, not its rulebook, and the caller has already
  // decided the move is legal from where it looked.
  const moved = await client.subscription.updateMany({
    where: { id, status: before.status },
    data: { status: next, ...(patch as Prisma.SubscriptionUpdateManyMutationInput) },
  });
  if (moved.count === 0) {
    throw new ConflictError({ messageKey: "membership.subscription_moved" });
  }
  const row = await client.subscription.findUniqueOrThrow({
    where: { id },
    include: SUBSCRIPTION_INCLUDE,
  });
  await captureChange(client, HistoryTargetType.Subscription, {
    before: trackedSubscription(before),
    after: trackedSubscription(row),
  });
  await bustEntitlements(row.userId);
  return describeSubscription(row);
}

/**
 * Everything one customer holds — their own, and nobody else's (AC4).
 *
 * The `userId` is the caller's own, resolved from the session by the
 * controller. There is deliberately no parameter for reading somebody else's:
 * an operator's view of a customer's memberships is a different function with
 * a different capability, so this one cannot be pointed at another account by
 * passing a different id.
 */
export async function listOwnSubscriptions(
  userId: string,
  at: Date = new Date(),
): Promise<{ subscriptions: SubscriptionView[] }> {
  const rows = await prisma.subscription.findMany({
    where: { userId },
    include: SUBSCRIPTION_INCLUDE,
    orderBy: [{ createdAt: "desc" }],
  });
  return { subscriptions: rows.map((row) => describeSubscription(row, at)) };
}

/** One of the caller's own subscriptions. Another customer's id is a 404. */
export async function readOwnSubscription(
  userId: string,
  id: string,
  at: Date = new Date(),
): Promise<{ subscription: SubscriptionView }> {
  const row = await prisma.subscription.findFirst({
    // Both conditions in ONE query, so a subscription belonging to somebody
    // else is indistinguishable from one that does not exist. Fetching by id
    // and then comparing the owner would answer "wrong customer" and "no such
    // subscription" differently, and the difference is an enumeration oracle.
    where: { id, userId },
    include: SUBSCRIPTION_INCLUDE,
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });
  const renewals = (await renewalsOf([row.id])).get(row.id) ?? [];
  return { subscription: { ...describeSubscription(row, at), renewals } };
}

/** The customer's active subscriptions, for entitlement resolution (T48.2a). */
export async function activeSubscriptionsFor(userId: string): Promise<SubscriptionRow[]> {
  return prisma.subscription.findMany({
    where: { userId, status: "ACTIVE" },
    include: SUBSCRIPTION_INCLUDE,
  });
}

/**
 * The membership plans an order's lines actually bought (T48.1c).
 *
 * Resolved from the line's `productEntryId` — the catalogue entry that priced
 * the plan — because that is the only link an ordinary order has to a
 * membership. There is deliberately no membership column on `OrderLine`: a
 * plan line IS an ordinary service line, and adding a column to mark it would
 * be the first step towards a membership-shaped order, which is the whole
 * thing T48.1c refuses.
 */
export async function plansOnOrder(
  tx: MembershipClient,
  lines: readonly { productEntryId: string | null }[],
): Promise<{ id: string }[]> {
  const entryIds = [...new Set(lines.map((l) => l.productEntryId).filter((id) => id !== null))];
  if (entryIds.length === 0) return [];
  return tx.membershipPlan.findMany({
    where: { productEntryId: { in: entryIds }, active: true },
    select: { id: true },
  });
}

/**
 * Has this order already activated this plan? (T48.1c AC2)
 *
 * The idempotency check. A settle transition can be replayed — a redelivered
 * payment webhook is the ordinary case, not the exotic one — and the second
 * run must activate nothing. Keyed on (order, plan) rather than on a flag,
 * because the flag would have to be written somewhere and the row already
 * carries the fact.
 */
export async function subscriptionForOrderPlan(
  tx: MembershipClient,
  orderId: string,
  planId: string,
): Promise<{ id: string } | null> {
  return tx.subscription.findFirst({ where: { orderId, planId }, select: { id: true } });
}

/**
 * End the subscriptions an order bought, after a refund or a cancellation
 * (T48.1c AC4).
 *
 * CANCELLED rather than deleted: the subscription is the evidence behind the
 * invoice, and M40 issues a credit note against that invoice rather than
 * unmaking it. A membership that vanished on refund would leave the credit note
 * citing something no longer there.
 */
export async function endSubscriptionsForOrder(
  tx: MembershipClient,
  orderId: string,
  at: Date = new Date(),
  /** Only these plans, for a return of part of the order (#9: F-195). */
  planIds?: readonly string[],
): Promise<number> {
  const rows = await tx.subscription.findMany({
    where: {
      orderId,
      status: { in: ["ACTIVE", "PENDING"] },
      ...(planIds ? { planId: { in: [...planIds] } } : {}),
    },
    include: SUBSCRIPTION_INCLUDE,
  });
  for (const before of rows) {
    const row = await tx.subscription.update({
      where: { id: before.id },
      data: { status: "CANCELLED", cancelledAt: at },
      include: SUBSCRIPTION_INCLUDE,
    });
    await captureChange(tx, HistoryTargetType.Subscription, {
      before: trackedSubscription(before),
      after: trackedSubscription(row),
    });
    await removeCustomerGroup(tx, row.userId, row.plan.customerGroupId);
    await bustEntitlements(row.userId);
  }
  return rows.length;
}

/**
 * The scheduled lifecycle sweep (M48 T48.3b).
 *
 * Subscriptions end on their own, and the transition has to be exactly-once:
 * a double transition that also double-notifies is the visible symptom, and the
 * invisible one is an entitlement that outlives its subscription because the
 * cache was never invalidated.
 *
 * ## Idempotency is a CONDITIONAL UPDATE, not a check
 *
 * Each transition is written with the current state in its `where` clause, so
 * two workers racing the same subscription both issue an UPDATE and exactly one
 * matches a row. The loser updates nothing and does no follow-on work. That is
 * the property a "read then decide then write" cannot have, and it is the same
 * technique `OrganizationInvitation.acceptedAt` already uses for single-use.
 *
 * ## Bounded per run, and resumable
 *
 * A page at a time, oldest first, following the reservation sweep's shape. A
 * backlog completes across runs rather than in one long transaction, and an
 * interruption loses at most the page in flight — every row it already moved is
 * committed and will not be picked up again, because the conditional update no
 * longer matches.
 */
export interface SweepOutcome {
  /** ACTIVE subscriptions past their end, moved into grace. */
  enteredGrace: number;
  /** Subscriptions whose grace ran out, or that had none. */
  expired: number;
}

/** How many rows one run moves, per transition. Bounded for the reason above. */
const SWEEP_PAGE = 200;

export async function sweepSubscriptionLifecycle(
  at: Date = new Date(),
  pageSize: number = SWEEP_PAGE,
): Promise<SweepOutcome> {
  const outcome: SweepOutcome = { enteredGrace: 0, expired: 0 };

  // --- active, past its end, with grace to give ----------------------------
  //
  // Ordered oldest-first so a backlog drains in the order it accumulated: the
  // member who lapsed first is the one whose notice is most overdue.
  const due = await prisma.subscription.findMany({
    where: { status: "ACTIVE", endsAt: { lt: at }, graceEndsAt: null },
    select: { id: true, userId: true, endsAt: true, plan: { select: { graceDays: true } } },
    orderBy: { endsAt: "asc" },
    take: pageSize,
  });

  for (const row of due) {
    const graceDays = row.plan.graceDays ?? (await defaultGraceDays());
    if (graceDays > 0 && row.endsAt) {
      const planned = new Date(row.endsAt.getTime() + graceDays * 86_400_000);
      // A retry already scheduled past the plan's grace keeps the member in it
      // until that try has been made (F-157).
      const retryAt = await latestScheduledRetry(row.id);
      const graceEndsAt =
        retryAt && retryAt.getTime() + RETRY_ROOM_MS > planned.getTime()
          ? new Date(retryAt.getTime() + RETRY_ROOM_MS)
          : planned;
      if (await enterGrace(row.id, row.userId, graceEndsAt)) outcome.enteredGrace += 1;
      continue;
    }
    // No grace configured: straight to expired, in the same conditional shape.
    if (await expireSubscription(row.id, row.userId)) outcome.expired += 1;
  }

  // --- in grace, and grace has run out -------------------------------------
  const lapsed = await prisma.subscription.findMany({
    where: { status: "ACTIVE", graceEndsAt: { lt: at } },
    select: { id: true, userId: true },
    orderBy: { graceEndsAt: "asc" },
    take: pageSize,
  });

  for (const row of lapsed) {
    if (await expireSubscription(row.id, row.userId)) outcome.expired += 1;
  }

  return outcome;
}

/** The room a retry is given after its time: the sweep that makes it may run late. */
const RETRY_ROOM_MS = 86_400_000;

/** The last renewal try the schedule has set for this subscription, if any. */
async function latestScheduledRetry(subscriptionId: string): Promise<Date | null> {
  const row = await prisma.subscriptionChargeAttempt.aggregate({
    where: { subscriptionId, outcome: { in: ["SOFT_DECLINE", "ERROR"] } },
    _max: { nextAttemptAt: true },
  });
  return row._max.nextAttemptAt;
}

/**
 * Keep a member in grace until a scheduled renewal try has been made (F-157).
 *
 * The plan's grace is a default and the dunning schedule is configuration; when
 * the schedule runs past the grace the member would lapse before the last try
 * and its message. The grace is moved out, never in, and only for a member
 * already in it: the one not yet there gets it from {@link enterGrace}'s caller.
 */
export async function extendGraceForRetry(subscriptionId: string, retryAt: Date): Promise<void> {
  const until = new Date(retryAt.getTime() + RETRY_ROOM_MS);
  const before = await prisma.subscription.findUnique({ where: { id: subscriptionId } });
  if (!before?.graceEndsAt || before.status !== "ACTIVE" || before.graceEndsAt >= until) return;
  const moved = await prisma.subscription.updateMany({
    where: { id: subscriptionId, status: "ACTIVE", graceEndsAt: before.graceEndsAt },
    data: { graceEndsAt: until },
  });
  if (moved.count !== 1) return;
  const after = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
  await captureChange(prisma, HistoryTargetType.Subscription, {
    before: trackedSubscription(before),
    after: trackedSubscription(after),
  });
  await bustEntitlements(before.userId);
}

/**
 * Move one subscription into grace. Returns whether THIS caller did it.
 *
 * The conditional update IS the idempotency, and it is a single function so
 * that the property can be tested where it lives: `graceEndsAt: null` in the
 * `where` clause means a second worker's update matches no row and returns
 * false, without ever having read anything.
 *
 * Exported for exactly that reason. Racing two whole sweeps does NOT test this
 * — their two reads serialise on the connection pool, so the second sweep
 * simply finds nothing and the test passes whether the update is conditional or
 * not. That version of the test stayed green with the guard removed, which is
 * how this seam came to exist.
 */
export async function enterGrace(id: string, userId: string, graceEndsAt: Date): Promise<boolean> {
  const moved = await prisma.subscription.updateMany({
    where: { id, status: "ACTIVE", graceEndsAt: null },
    data: { graceEndsAt },
  });
  if (moved.count !== 1) return false;
  await recordSweepTransition(id, "grace");
  await bustEntitlements(userId);
  // Once per occurrence, and it is the conditional update above that makes that
  // true — only the worker that MOVED the row gets here, so a second sweep
  // notifies nobody. No reminder machinery needed: this is an event, not a
  // schedule (T48.3c AC1).
  await notifyMembership(id, "membership.grace_started");
  return true;
}

/** Expire one subscription. Returns whether THIS caller did it. */
export async function expireSubscription(id: string, userId: string): Promise<boolean> {
  const moved = await prisma.subscription.updateMany({
    where: { id, status: "ACTIVE" },
    data: { status: "EXPIRED" },
  });
  if (moved.count !== 1) return false;
  await recordSweepTransition(id, "expired");
  // …and out of the plan's customer group, if it put them there (T48.1d AC3).
  // Only the rows this membership wrote: a manual assignment survives.
  await releasePlanCustomerGroup(id);
  await bustEntitlements(userId);
  await notifyMembership(id, "membership.expired");
  return true;
}

/** Remove the plan's conferred group from the holder, on expiry. */
async function releasePlanCustomerGroup(subscriptionId: string): Promise<void> {
  const row = await prisma.subscription.findUnique({
    where: { id: subscriptionId },
    select: { userId: true, plan: { select: { customerGroupId: true } } },
  });
  if (row) await removeCustomerGroup(prisma, row.userId, row.plan.customerGroupId);
}

/**
 * The grace period an instance gives when a plan does not say (T48.3c).
 *
 * Per plan OR global, which is the decision T48.3c's sub-task asks for: the
 * plan's own value wins when set, and this is the fallback. Zero means no
 * grace at all, which is a legitimate configuration rather than a missing one.
 */
export const GRACE_DAYS_SETTING_KEY = "membership_grace_days";
export const DEFAULT_GRACE_DAYS = 14;

export async function defaultGraceDays(): Promise<number> {
  const value = await resolveSettingValue(GRACE_DAYS_SETTING_KEY);
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : DEFAULT_GRACE_DAYS;
}

/**
 * Record the sweep's transition in the change history, attributed to the SYSTEM
 * actor (AC5).
 *
 * Read back AFTER the conditional update rather than captured before it, so the
 * history records what actually happened rather than what was intended — and so
 * only the worker that WON the update writes a history row.
 */
async function recordSweepTransition(id: string, to: "grace" | "expired"): Promise<void> {
  const row = await prisma.subscription.findUnique({
    where: { id },
    include: SUBSCRIPTION_INCLUDE,
  });
  if (!row) return;
  await captureChange(prisma, HistoryTargetType.Subscription, {
    // The before/after pair is synthesised from the one field the sweep moved,
    // which is enough for the history to say what changed and honest about
    // what it does not know: the sweep did not read the row before updating it,
    // deliberately, because reading first is what reintroduces the race.
    before: {
      ...trackedSubscription(row),
      ...(to === "expired" ? { status: "ACTIVE" } : { graceEndsAt: null }),
    },
    after: trackedSubscription(row),
    operation: "UPDATE",
  });
}

/**
 * Tell the holder about a lifecycle transition (T48.3c).
 *
 * Called only from the branch that WON the conditional update, so "once per
 * occurrence" is a property of the caller rather than something this has to
 * enforce. A second sweep moves no row and therefore reaches nothing here.
 *
 * Errors are swallowed: a notification that failed must not roll back a
 * transition that already happened, and the alternative — a membership stuck
 * in ACTIVE because an SMTP server was down — is much worse than a missed
 * email. `notify()` logs its own failures.
 */
async function notifyMembership(subscriptionId: string, eventKey: string): Promise<void> {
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
        endsAt: row.endsAt?.toISOString().slice(0, 10) ?? "",
        graceEndsAt: row.graceEndsAt?.toISOString().slice(0, 10) ?? "",
      },
      { user: contactAddressOf(row.user) },
    );
  } catch (error) {
    logger.warn({ subscriptionId, eventKey, error }, "membership notification failed");
  }
}

// --- the customer's control of their own membership (M48 T48.4c) ------------

/**
 * Turn automatic renewal off — WITHOUT cancelling (AC2).
 *
 * The distinction customers complain about when a system gets it wrong, and it
 * is easy to implement as a cancellation by accident. Turning renewal off must
 * leave the membership running to the end date that was already paid for: what
 * changes is only that nothing will charge them again.
 *
 * The mandate is deliberately KEPT. Detaching it would mean turning renewal
 * back on required entering a card again, which is how "off and on again"
 * becomes a lost period (AC6) — and the card is the customer's to revoke
 * separately if that is what they meant.
 */
export async function setAutoRenew(
  userId: string,
  subscriptionId: string,
  autoRenew: boolean,
): Promise<{ subscription: SubscriptionView }> {
  const row = await prisma.subscription.findFirst({
    // Ownership in the SAME query as the id, so another customer's
    // subscription is indistinguishable from one that does not exist.
    where: { id: subscriptionId, userId },
    select: {
      id: true,
      status: true,
      endsAt: true,
      mandateId: true,
      autoRenew: true,
      // 🔴 The STATUS, not only the pointer (#890). This selected `mandateId`
      // alone and asked whether it was non-null, which is the same rule the
      // check constraint encodes and is not the rule that matters: a revoked
      // card leaves a non-null id behind, so "there is a card" was answered yes
      // for a card the gateway had already released.
      mandate: { select: { status: true } },
    },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });

  // Turning it ON needs a membership that is still running (F-526): an ended one
  // would be set to renew and be picked up by nothing, and the customer told
  // "yes". Turning it OFF stays allowed on any status, so a membership that
  // ended while still marked to renew can be put right.
  if (autoRenew && row.status !== "ACTIVE") {
    throw new ConflictError({ messageKey: "membership.not_active" });
  }

  // Turning it ON needs something CHARGEABLE. `mandateId` non-null is the floor
  // — the check constraint refuses the row below that anyway, and this is the
  // message rather than a 500 — but the question is whether the next sweep
  // could actually take the money, and only an ACTIVE mandate can. The same
  // 409 answers both: from the customer's side "we have no usable card for
  // this" is one fact, and naming which of the two it is tells them nothing
  // they can act on differently.
  //
  // #890 closes the stale pointer at its source as well (`stopRenewalsOn` no
  // longer filters on `autoRenew`), so on a repaired system this branch is
  // reached by a mandate that went non-ACTIVE some other way. Both repairs are
  // kept: the first stops the pointer existing, the second stops it mattering.
  if (autoRenew && row.mandate?.status !== "ACTIVE") {
    throw new ConflictError({ messageKey: "membership.auto_renew_needs_card" });
  }

  const updated = await prisma.subscription.update({
    where: { id: row.id },
    data: { autoRenew },
    include: SUBSCRIPTION_INCLUDE,
  });

  // Told only when it actually changed: a customer who presses "off" twice
  // should not be emailed twice.
  if (autoRenew !== row.autoRenew && !autoRenew) {
    await notifyMembership(row.id, "membership.auto_renew_off");
  }
  return { subscription: describeSubscription(updated) };
}

/**
 * Put one of the customer's stored cards on a membership (F-154).
 *
 * Replacing a card detaches every membership that used the old one, and the only
 * writer of the pointer was the purchase that created the membership, so
 * renewal could never be switched on again. This is the second writer, and it
 * is only a pointer: whether the membership renews is still the customer's
 * separate consent, given at `setAutoRenew`. A membership already renewing on
 * another card is moved to this one with its renewal left as it is, which is
 * how a customer swaps cards without a gap, and why removing the replaced card
 * afterwards no longer switches renewal off.
 *
 * Both ids are the caller's own and a miss on either is the same 404 as one
 * that does not exist. The card has to be ACTIVE and the membership ACTIVE.
 */
export async function attachMandate(
  userId: string,
  subscriptionId: string,
  mandateId: string,
): Promise<{ subscription: SubscriptionView }> {
  const subscription = await prisma.subscription.findFirst({
    where: { id: subscriptionId, userId },
    select: { id: true, status: true },
  });
  if (!subscription) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });
  const mandate = await prisma.paymentMandate.findFirst({
    where: { id: mandateId, userId },
    select: { id: true, status: true },
  });
  if (!mandate) throw new NotFoundError({ messageKey: "membership.mandate_not_found" });
  if (subscription.status !== "ACTIVE") {
    throw new ConflictError({ messageKey: "membership.not_active" });
  }
  if (mandate.status !== "ACTIVE") {
    throw new ConflictError({ messageKey: "membership.mandate_not_chargeable" });
  }
  // The status is in the write, so a membership that ended between the read and
  // here takes no card.
  const moved = await prisma.subscription.updateMany({
    where: { id: subscription.id, userId, status: "ACTIVE" },
    data: { mandateId: mandate.id },
  });
  if (moved.count !== 1) throw new ConflictError({ messageKey: "membership.not_active" });
  const row = await prisma.subscription.findUniqueOrThrow({
    where: { id: subscription.id },
    include: SUBSCRIPTION_INCLUDE,
  });
  // The member hears that a card now stands behind this membership (F-234).
  await notifyMandateChanged(mandate.id, `attached:${subscription.id}`);
  return { subscription: describeSubscription(row) };
}

/**
 * What the customer is about to be charged, and when (AC1).
 *
 * The card is described exactly as the PROVIDER described it, never assembled
 * here — see `PaymentMandate`. Null when nothing will be charged, which is the
 * honest answer for a membership that does not renew itself rather than a
 * fabricated "next charge" date.
 */
export interface NextChargeView {
  chargeAt: Date | null;
  amountMinor: number | null;
  currencyCode: string | null;
  card: { brand: string | null; last4: string | null } | null;
}

export async function nextCharge(
  userId: string,
  subscriptionId: string,
  now: Date = new Date(),
): Promise<{ nextCharge: NextChargeView }> {
  const row = await prisma.subscription.findFirst({
    where: { id: subscriptionId, userId },
    select: {
      endsAt: true,
      autoRenew: true,
      orderId: true,
      mandate: { select: { displayBrand: true, displayLast4: true, status: true } },
      plan: { select: { productEntryId: true } },
    },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });

  if (!row.autoRenew || !row.mandate || row.mandate.status !== "ACTIVE") {
    return {
      nextCharge: { chargeAt: null, amountMinor: null, currencyCode: null, card: null },
    };
  }

  // The price is the one the renewal will charge, from the same function (F-158):
  // the member's own price and currency, with the tax the checkout would work
  // out. A figure shown here that differed from the one taken would be worse
  // than showing none.
  const price = await resolveRenewalPrice({
    userId,
    productEntryId: row.plan.productEntryId,
    firstOrderId: row.orderId,
    at: now,
  });

  // Never a date that has passed. A membership that ended before the sweep got
  // round to it is charged by the next run, or by the retry already scheduled.
  let chargeAt = row.endsAt;
  if (chargeAt && chargeAt <= now) {
    const retry = await prisma.subscriptionChargeAttempt.findFirst({
      where: {
        subscriptionId,
        outcome: { in: ["SOFT_DECLINE", "ERROR"] },
        nextAttemptAt: { gt: now },
      },
      orderBy: { nextAttemptAt: "asc" },
      select: { nextAttemptAt: true },
    });
    chargeAt = retry?.nextAttemptAt ?? now;
  }

  return {
    nextCharge: {
      chargeAt,
      amountMinor: price?.amountMinor ?? null,
      currencyCode: price?.currencyCode ?? null,
      card: { brand: row.mandate.displayBrand, last4: row.mandate.displayLast4 },
    },
  };
}
