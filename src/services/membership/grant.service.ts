import { contactAddressOf } from "../notifications/contact-address.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { NotFoundError, ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { whereForOrg, type OrgScope } from "../authz/scope.js";
import { bustEntitlements } from "../../lib/cache/entitlement-cache.js";
import { notify } from "../notifications/notify.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { consumeQuota, type QuotaBalance } from "./quota.service.js";
import { logger } from "../../lib/logger.js";
import {
  activate,
  describeSubscription,
  readOwnSubscription,
  renewalsOf,
  transition,
  type MembershipClient,
  type SubscriptionView,
} from "./subscription.service.js";

/**
 * Giving a membership away, and taking it back (M48 T48.1d).
 *
 * The first members of an inner circle are invited, not converted. This is the
 * path that has no order behind it, which is exactly why it is gated on its own
 * permission and audited on both ends: `subscriptions.process` is separable
 * from `membership_plans.*` precisely so that whoever may edit the price list
 * cannot also hand themselves the top tier for nothing.
 *
 * ## The CustomerGroup mapping, and the bug it is shaped around
 *
 * A plan may confer a customer group, so a membership reaches the existing
 * price-list and campaign machinery rather than growing a second one. The
 * hazard is that two writers now touch `user_customer_groups`: an operator
 * assigning somebody by hand, and a membership conferring a group on
 * activation.
 *
 * Without a provenance marker each would undo the other — and the direction
 * that hurts is expiry deleting a MANUAL assignment. `UserCustomerGroup.source`
 * is that marker: activation writes `MEMBERSHIP` rows, expiry removes only
 * those, and a hand-assigned row is never touched. A row of unknown provenance
 * defaults to `MANUAL`, which is the safe direction.
 */

export interface GrantActor {
  id: string;
  organizationId: string;
  orgScope: OrgScope;
}

export interface GrantInput {
  userId: string;
  planId: string;
  /** Why. Required — an access grant nobody can account for is the thing an audit asks about. */
  reason: string;
  /** An explicit end, for a fixed-period grant. Omit to take the plan's term. */
  endsAt?: Date | null;
}

/** Give somebody a membership without payment. */
export async function grantMembership(
  actor: GrantActor,
  input: GrantInput,
): Promise<{ subscription: SubscriptionView }> {
  const reason = input.reason?.trim() ?? "";
  if (reason.length === 0) {
    throw new ValidationError({ reason: "membership.grant_reason_required" });
  }

  // The plan must be one this operator's organisation owns. A grant on another
  // tenant's plan would put their entitlements on this tenant's customer.
  const plan = await prisma.membershipPlan.findFirst({
    where: { id: input.planId, ...whereForOrg(actor.orgScope, actor.organizationId) },
    select: { id: true, key: true, customerGroupId: true },
  });
  if (!plan) throw new NotFoundError({ messageKey: "membership.plan_not_found" });

  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, deletedAt: true },
  });
  if (!user) throw new NotFoundError({ messageKey: "user.not_found" });
  // A deleted account is not somebody to give access to, and an end already
  // past is a grant that ends before it begins (F-467).
  if (user.deletedAt) throw new ValidationError({ userId: "membership.grant_user_deleted" });
  if (input.endsAt && input.endsAt.getTime() <= Date.now()) {
    throw new ValidationError({ endsAt: "membership.grant_ends_in_past" });
  }

  const { subscription } = await activate({
    userId: input.userId,
    planId: plan.id,
    source: "GRANTED",
    grantReason: reason,
    grantedById: actor.id,
    ...(input.endsAt !== undefined ? { endsAt: input.endsAt } : {}),
  });

  // The plan's group was applied by `activate`, inside its transaction (F-468).

  await recordAudit({
    actorId: actor.id,
    action: AuditAction.MembershipGranted,
    targetType: AuditTargetType.Subscription,
    targetId: subscription.id,
    organizationId: actor.organizationId,
    // The reason is recorded here as well as on the row: the audit log is where
    // "who gave this away, and why" is asked, and it must answer without a join
    // to a table a retention policy might one day touch.
    metadata: { plan: plan.key, userId: input.userId, reason },
  });
  // Somebody receiving access they did not buy should be told WHY. The
  // alternative is a customer discovering a benefit they cannot account for.
  await notifyGrant(input.userId, subscription.id, "membership.granted", reason);
  return { subscription };
}

/**
 * Take a granted membership back. The entitlements stop immediately (AC6).
 *
 * `CANCELLED` rather than deleted, on the refund path's reasoning: the record
 * of what somebody was given and when has to survive the taking back, or an
 * operator cannot answer for either act.
 */
export async function revokeMembership(
  actor: GrantActor,
  subscriptionId: string,
  reason: string,
  /**
   * The customer the caller named (#1279). A route that names one person and
   * revokes another's membership is answered as not found.
   */
  userId?: string,
): Promise<{ subscription: SubscriptionView }> {
  const trimmed = reason?.trim() ?? "";
  if (trimmed.length === 0) {
    throw new ValidationError({ reason: "membership.revoke_reason_required" });
  }

  const row = await prisma.subscription.findFirst({
    where: {
      id: subscriptionId,
      ...(userId !== undefined ? { userId } : {}),
      plan: whereForOrg(actor.orgScope, actor.organizationId),
    },
    select: {
      id: true,
      userId: true,
      status: true,
      plan: { select: { key: true, customerGroupId: true } },
    },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });
  // An ended or already revoked membership is answered as it stands (F-465): no
  // second cancelling date, no second audit row, no second letter.
  if (row.status === "EXPIRED" || row.status === "CANCELLED") {
    return readOwnSubscription(row.userId, row.id);
  }

  const subscription = await transition(subscriptionId, "CANCELLED", { cancelledAt: new Date() });
  await removeCustomerGroup(prisma, row.userId, row.plan.customerGroupId);
  // Belt and braces: `transition` already busts, and so does the group change.
  // A revoke that left a cached entitlement standing is access after it was
  // taken away, which is the one failure this path must not have.
  await bustEntitlements(row.userId);

  await recordAudit({
    actorId: actor.id,
    action: AuditAction.MembershipRevoked,
    targetType: AuditTargetType.Subscription,
    targetId: subscriptionId,
    organizationId: actor.organizationId,
    metadata: { plan: row.plan.key, userId: row.userId, reason: trimmed },
  });
  await notifyGrant(row.userId, subscriptionId, "membership.revoked", trimmed);
  return { subscription };
}

/** The share of the allowance at or below which a member is told it is nearly used up. */
export const ALLOWANCE_LOW_SETTING_KEY = "membership_allowance_low_percent";
const DEFAULT_ALLOWANCE_LOW_PERCENT = 20;

/**
 * Record use of a member's allowance that happened outside the product (F-151):
 * a download handed over at a counter, a session attended, a voucher honoured.
 *
 * The only path to the allowance for an operator, and it is the ledger's own
 * (`consumeQuota`): a row with the amount, the reason and the actor, under the
 * subscription's row lock, so the figure still reconciles. The key makes a
 * retried request take nothing twice, and a replay is neither audited nor
 * announced again. Organisation-scoped like the grant and the revoke, and named
 * under THIS customer's path or not found.
 *
 * Crossing the low-allowance threshold tells the member, once per period: the
 * dedupe key carries the period, so the one message stands however many uses
 * follow, and the next period (a renewal refills the allowance) can say it again.
 */
export async function recordUsage(
  actor: GrantActor,
  input: {
    userId: string;
    subscriptionId: string;
    amount: number;
    reason: string;
    idempotencyKey: string;
  },
): Promise<{ balance: QuotaBalance }> {
  const reason = input.reason?.trim() ?? "";
  if (reason.length === 0) {
    throw new ValidationError({ reason: "membership.quota_reason_required" });
  }
  const row = await prisma.subscription.findFirst({
    where: {
      id: input.subscriptionId,
      userId: input.userId,
      plan: whereForOrg(actor.orgScope, actor.organizationId),
    },
    select: {
      id: true,
      userId: true,
      startsAt: true,
      endsAt: true,
      plan: { select: { key: true, name: true, quotaUnit: true } },
      user: { select: { email: true, phone: true, firstName: true } },
    },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });

  const replay = await prisma.membershipUsage.findFirst({
    where: { subscriptionId: row.id, idempotencyKey: input.idempotencyKey },
    select: { id: true },
  });
  const before = await prisma.subscription.findUniqueOrThrow({
    where: { id: row.id },
    select: { quotaRemaining: true },
  });
  const balance = await consumeQuota({
    subscriptionId: row.id,
    amount: input.amount,
    reason,
    actorId: actor.id,
    idempotencyKey: input.idempotencyKey,
  });
  if (replay) return { balance };

  await recordAudit({
    actorId: actor.id,
    action: AuditAction.MembershipUsageRecorded,
    targetType: AuditTargetType.Subscription,
    targetId: row.id,
    organizationId: actor.organizationId,
    metadata: {
      plan: row.plan.key,
      userId: row.userId,
      amount: input.amount,
      reason,
      idempotencyKey: input.idempotencyKey,
      remaining: balance.remaining,
    },
  });

  if (balance.allowance !== null && balance.remaining !== null) {
    const percent = await allowanceLowPercent();
    const limit = Math.floor((balance.allowance * percent) / 100);
    const wasAbove = (before.quotaRemaining ?? balance.allowance) > limit;
    if (wasAbove && balance.remaining <= limit) {
      const period = (row.endsAt === null ? row.startsAt : row.endsAt).toISOString().slice(0, 10);
      try {
        await notify(
          "membership.allowance_low",
          {
            firstName: row.user.firstName ?? "",
            planName: row.plan.name,
            remaining: String(balance.remaining),
            unit: row.plan.quotaUnit ?? "",
          },
          {
            user: contactAddressOf(row.user),
            dedupeKey: `membership.allowance_low-${row.id}-${period}`,
          },
        );
      } catch (error) {
        logger.warn({ subscriptionId: row.id, error }, "the low-allowance notice failed");
      }
    }
  }
  return { balance };
}

async function allowanceLowPercent(): Promise<number> {
  const value = await resolveSettingValue(ALLOWANCE_LOW_SETTING_KEY);
  return typeof value === "number" && value >= 0 && value <= 100
    ? value
    : DEFAULT_ALLOWANCE_LOW_PERCENT;
}

/**
 * Tell the customer about a grant or a revoke, with the reason.
 *
 * Both ends, and both with the reason: access appearing and disappearing
 * without explanation is what generates a support ticket rather than an
 * understanding. Failures are swallowed — an email that did not send must not
 * undo a grant that did.
 */
async function notifyGrant(
  userId: string,
  subscriptionId: string,
  eventKey: string,
  reason: string,
): Promise<void> {
  try {
    const row = await prisma.subscription.findUnique({
      where: { id: subscriptionId },
      select: {
        endsAt: true,
        user: { select: { email: true, phone: true, firstName: true } },
        plan: { select: { name: true } },
      },
    });
    if (!row) return;
    await notify(
      eventKey,
      {
        firstName: row.user.firstName ?? "",
        planName: row.plan.name,
        reason,
        endsAt: row.endsAt?.toISOString().slice(0, 10) ?? "",
      },
      { user: contactAddressOf(row.user) },
    );
  } catch (error) {
    logger.warn({ userId, eventKey, error }, "membership grant notification failed");
  }
}

/**
 * Put the customer in the plan's group, if it has one (AC2).
 *
 * Does NOTHING when a row already exists, whatever its provenance. An existing
 * MANUAL row must not be rewritten to MEMBERSHIP — that would make it deletable
 * by a later expiry, which is the bug this whole mechanism exists to prevent,
 * arriving by the back door.
 */
export async function applyCustomerGroup(
  client: MembershipClient,
  userId: string,
  groupId: string | null,
): Promise<void> {
  if (!groupId) return;
  // One statement that does nothing when the row is there (ON CONFLICT DO NOTHING):
  // a find-then-create lets the second of two writers fail on the key and abort
  // the transaction it is in, and takes the membership down with it (F-468).
  await client.userCustomerGroup.createMany({
    data: [{ userId, groupId, source: "MEMBERSHIP" }],
    skipDuplicates: true,
  });
}

/**
 * Take the customer out of the plan's group — only if the membership put them
 * there (AC3).
 *
 * `deleteMany` with `source: "MEMBERSHIP"` in the where clause. A manually
 * assigned row matches nothing and is left exactly as it was.
 */
export async function removeCustomerGroup(
  client: MembershipClient,
  userId: string,
  groupId: string | null,
): Promise<void> {
  if (!groupId) return;
  // Another active membership of the same person may give the same group (F-466):
  // the row stays while any does. Callers move the ending subscription out of
  // ACTIVE before they ask, so it is not counted.
  const stillGiven = await client.subscription.count({
    where: { userId, status: "ACTIVE", plan: { customerGroupId: groupId } },
  });
  if (stillGiven > 0) return;
  await client.userCustomerGroup.deleteMany({
    where: { userId, groupId, source: "MEMBERSHIP" },
  });
}

/** An operator's view of one customer's memberships. */
export async function listSubscriptionsFor(
  actor: GrantActor,
  filter: { userId?: string; source?: "PURCHASED" | "GRANTED"; status?: string } = {},
): Promise<{ subscriptions: SubscriptionView[] }> {
  const where: Prisma.SubscriptionWhereInput = {
    // Narrowed through the PLAN, which is where a subscription's organisation
    // lives — the row itself has no column, deliberately (see scoped-tables).
    plan: whereForOrg(actor.orgScope, actor.organizationId),
    ...(filter.userId ? { userId: filter.userId } : {}),
    // AC5: reporting can tell a given membership from a bought one. The column
    // exists rather than being inferred from a null order, because a purchased
    // subscription whose order was purged also has none.
    ...(filter.source ? { source: filter.source } : {}),
    ...(filter.status ? { status: filter.status as never } : {}),
  };
  const rows = await prisma.subscription.findMany({
    where,
    include: { plan: { select: { key: true, name: true, entitlements: true } } },
    orderBy: [{ createdAt: "desc" }],
    take: 200,
  });
  const renewals = await renewalsOf(rows.map((row) => row.id));
  return {
    subscriptions: rows.map((row) => ({
      ...describeSubscription(row),
      renewals: renewals.get(row.id) ?? [],
    })),
  };
}
