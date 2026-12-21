import { contactAddressOf } from "../notifications/contact-address.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { NotFoundError, ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { whereForOrg, type OrgScope } from "../authz/scope.js";
import { bustEntitlements } from "../../lib/cache/entitlement-cache.js";
import { notify } from "../notifications/notify.js";
import { logger } from "../../lib/logger.js";
import {
  activate,
  describeSubscription,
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

  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true } });
  if (!user) throw new NotFoundError({ messageKey: "user.not_found" });

  const { subscription } = await activate({
    userId: input.userId,
    planId: plan.id,
    source: "GRANTED",
    grantReason: reason,
    grantedById: actor.id,
    ...(input.endsAt !== undefined ? { endsAt: input.endsAt } : {}),
  });

  await applyCustomerGroup(prisma, input.userId, plan.customerGroupId);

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
    select: { id: true, userId: true, plan: { select: { key: true, customerGroupId: true } } },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });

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
  const existing = await client.userCustomerGroup.findUnique({
    where: { userId_groupId: { userId, groupId } },
    select: { source: true },
  });
  if (existing) return;
  await client.userCustomerGroup.create({ data: { userId, groupId, source: "MEMBERSHIP" } });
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
