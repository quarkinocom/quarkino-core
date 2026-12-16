import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { sqlForOrg } from "../../services/authz/scope.js";
import type { ReportScopeInput } from "../../services/reports/types.js";

/**
 * The read side of the membership report (M59 T59.8, #523).
 *
 * ## Every figure here is derived from DATES, never from the current status
 *
 * 🔴 This is the constraint the whole read is shaped by, and it is worth
 * stating before the SQL rather than discovering in it. `Subscription.status`
 * is the state a row is in **now**. There is no status history, so "how many
 * were active in March" cannot be answered by counting `ACTIVE` rows: a
 * subscription that ran all through March and expired in April is `EXPIRED`
 * today, and a `WHERE status = 'ACTIVE'` would say March had one fewer member
 * than it did. Worse, the answer would change every time the report was
 * re-run, which is the property a closed period must not have.
 *
 * So a subscription is treated as entitling at an instant when its DATES say
 * so: it had started, it had not ended, and it had not been cancelled. The one
 * thing status is used for is excluding `PENDING`, which entitles nothing by
 * definition and whose dates describe a term nobody has paid for.
 *
 * The cost is stated rather than hidden: a `SUSPENDED` subscription is counted
 * as entitling for the part of the window before it was suspended, because
 * nothing records when the suspension began. The report says so in its `meta`.
 *
 * ## 🔴 Grace recovery cannot be read off the subscription row
 *
 * The breakdown says grace conversion is computed "from `Subscription.graceEndsAt`
 * and the subsequent status". That premise is stale, and the code says so:
 *
 * - `renewal.service.ts` sets **`graceEndsAt: null`** when a renewal lands. A
 *   membership that came back therefore looks exactly like one that never
 *   entered grace — there is no trace left on the row.
 * - It captured no change record either, so the history that tracks
 *   `graceEndsAt` never saw the transition. **Fixed by #745**: the renewal now
 *   captures, so a recovery IS recorded — including a renewal made by hand,
 *   which is the half this report cannot see. Moving the numerator onto the
 *   change history would remove the floor caveat below, and is worth doing once
 *   there is history old enough to read.
 * - `expireSubscription` does NOT clear it, so a membership that LAPSED keeps
 *   its `graceEndsAt` and is readable.
 *
 * A conversion rate built on the row alone would therefore count every recovery
 * as a loss — 0%, confidently, about the feature the metric exists to judge.
 *
 * The durable evidence is `SubscriptionChargeAttempt`: it survives the renewal,
 * it carries `periodKey` (the ISO day of the term end being renewed) and
 * `attemptedAt`, and a SUCCEEDED attempt made AFTER its own period end is a
 * charge that landed once the term had already run out — which is what being in
 * grace means. So:
 *
 * - `graceRecovered` — a successful charge in the window, attempted after the
 *   period it was renewing had ended.
 * - `graceLapsed` — `graceEndsAt` fell in the window and the row is `EXPIRED`.
 * - `graceResolved` — the two together: grace that has an outcome.
 * - `graceUnresolved` — still inside its grace at the window's edge, and in
 *   NEITHER half.
 *
 * The limit, stated because it is real: a member who renews BY HAND writes no
 * charge attempt, so a manual recovery is invisible and the rate is a floor
 * rather than an exact figure. That is the honest direction — an unrecorded
 * recovery shows up as a lapse, whereas the row-only version reports zero
 * conversion and looks like data.
 */

function toNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value ?? 0);
}

export interface MembershipQuery {
  from: Date;
  to: Date;
  scope: ReportScopeInput;
}

export interface MembershipRow {
  planKey: string;
  planName: string;
  currency: string;
  /** Every subscription of this plan and currency that ever entitled anything. */
  members: number;
  activeAtStart: number;
  activeAtEnd: number;
  started: number;
  ended: number;
  granted: number;
  autoRenewing: number;
  withMandate: number;
  graceLapsed: number;
  graceRecovered: number;
  graceUnresolved: number;
  payingMembers: number;
  lifetimeValueMinor: number;
}

/**
 * One grouped scan, per plan and per currency.
 *
 * Money is grouped by the ORDER's currency because that is where a membership's
 * money is: the plan's price lives on a catalogue entry, and the order carries
 * the snapshot of what was actually charged. A member with no order — a granted
 * membership, or a purchase whose order was purged — falls in the `-` currency
 * group, whose money columns are zero because there is no money, not because
 * nobody paid.
 */
export async function loadMembershipMetrics(query: MembershipQuery): Promise<MembershipRow[]> {
  const org = sqlForOrg(
    query.scope.orgScope,
    query.scope.organizationId,
    Prisma.raw('p."organization_id"'),
  );

  // Entitling at an instant, spelled once and used four times.
  const activeAt = (at: Prisma.Sql): Prisma.Sql => Prisma.sql`
    s.status <> 'PENDING'
    AND s.starts_at <= ${at}
    AND (s.ends_at IS NULL OR s.ends_at > ${at})
    AND (s.cancelled_at IS NULL OR s.cancelled_at > ${at})
  `;

  const rows = await prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    WITH recovered AS (
      -- A charge that SUCCEEDED after the period it was renewing had already
      -- ended: the member was past their term, which is what grace is. One row
      -- per subscription, so the join below cannot fan a count out across a
      -- dunning sequence.
      SELECT a.subscription_id AS subscription_id
        FROM subscription_charge_attempts a
       WHERE a.outcome = 'SUCCEEDED'
         AND a.attempted_at BETWEEN ${query.from} AND ${query.to}
         AND a.attempted_at::date > a.period_key::date
       GROUP BY a.subscription_id
    )
    SELECT p.key AS "planKey",
           p.name AS "planName",
           COALESCE(o.currency, '-') AS "currency",

           -- The drill-through's own denominator: every non-PENDING row in the
           -- cell. It is a column rather than a derivation because the engine
           -- compares the drill's recomputed figure against the CELL, and a
           -- measure that is not an aggregate over the returned records refuses
           -- every time it is opened.
           COUNT(*) FILTER (WHERE s.status <> 'PENDING') AS "members",

           COUNT(*) FILTER (WHERE ${activeAt(Prisma.sql`${query.from}`)}) AS "activeAtStart",
           COUNT(*) FILTER (WHERE ${activeAt(Prisma.sql`${query.to}`)}) AS "activeAtEnd",
           COUNT(*) FILTER (
             WHERE s.status <> 'PENDING' AND s.starts_at BETWEEN ${query.from} AND ${query.to}
           ) AS "started",

           -- Stopped entitling INSIDE the window: cancelled in it, or ran to an
           -- end date in it. A row whose term ends inside the window but which
           -- is still ACTIVE has been renewed, and did not churn.
           COUNT(*) FILTER (
             WHERE s.status <> 'PENDING'
               AND (
                 (s.cancelled_at BETWEEN ${query.from} AND ${query.to})
                 OR (s.cancelled_at IS NULL
                     AND s.ends_at BETWEEN ${query.from} AND ${query.to}
                     AND s.status IN ('EXPIRED', 'CANCELLED'))
               )
           ) AS "ended",

           COUNT(*) FILTER (WHERE s.source = 'GRANTED') AS "granted",
           COUNT(*) FILTER (WHERE s.auto_renew = true) AS "autoRenewing",
           COUNT(*) FILTER (WHERE s.mandate_id IS NOT NULL) AS "withMandate",

           -- Grace RESOLVED inside the window: it ran out in the window, so we
           -- know how it came out. One still inside its grace at the window's
           -- edge is deliberately in neither the numerator nor the denominator
           -- and is counted on its own.
           COUNT(*) FILTER (
             WHERE s.grace_ends_at BETWEEN ${query.from} AND ${query.to}
               AND s.status = 'EXPIRED'
           ) AS "graceLapsed",
           COUNT(*) FILTER (WHERE rc.subscription_id IS NOT NULL) AS "graceRecovered",
           COUNT(*) FILTER (
             WHERE s.grace_ends_at > ${query.to} AND s.status = 'ACTIVE'
           ) AS "graceUnresolved",

           COUNT(DISTINCT o.id) AS "payingMembers",
           COALESCE(SUM(o.total_cents), 0) AS "lifetimeValueMinor"

      FROM subscriptions s
      JOIN membership_plans p ON p.id = s.plan_id
      LEFT JOIN orders o ON o.id = s.order_id AND o.paid_at IS NOT NULL
      LEFT JOIN recovered rc ON rc.subscription_id = s.id
     WHERE ${org}
     GROUP BY p.key, p.name, COALESCE(o.currency, '-')
     ORDER BY COUNT(*) FILTER (WHERE ${activeAt(Prisma.sql`${query.to}`)}) DESC, p.key ASC
  `);

  return rows.map((r) => ({
    planKey: String(r.planKey),
    planName: String(r.planName),
    currency: String(r.currency),
    members: toNumber(r.members),
    activeAtStart: toNumber(r.activeAtStart),
    activeAtEnd: toNumber(r.activeAtEnd),
    started: toNumber(r.started),
    ended: toNumber(r.ended),
    granted: toNumber(r.granted),
    autoRenewing: toNumber(r.autoRenewing),
    withMandate: toNumber(r.withMandate),
    graceLapsed: toNumber(r.graceLapsed),
    graceRecovered: toNumber(r.graceRecovered),
    graceUnresolved: toNumber(r.graceUnresolved),
    payingMembers: toNumber(r.payingMembers),
    lifetimeValueMinor: toNumber(r.lifetimeValueMinor),
  }));
}

export interface MembershipMembersQuery {
  planKey: string;
  currency: string;
  scope: ReportScopeInput;
  skip: number;
  take: number;
}

export interface MembershipMemberRow {
  subscriptionId: string;
  email: string;
  userId: string;
  status: string;
  source: string;
  startsAt: string;
  endsAt: string | null;
  autoRenew: boolean;
  currency: string;
  paidMinor: number;
}

/**
 * The members behind one cell — bounded, paginated, counted in SQL.
 *
 * 🔒 This is the only place in the milestone where a membership figure becomes
 * a list of named people, which is why the drill-through declares BOTH a record
 * permission and a personal-column permission. The summary is a count; this is
 * the customer list.
 */
export async function loadMembershipMembers(
  query: MembershipMembersQuery,
): Promise<{ records: MembershipMemberRow[]; total: number; paying: number }> {
  const org = sqlForOrg(
    query.scope.orgScope,
    query.scope.organizationId,
    Prisma.raw('p."organization_id"'),
  );
  // PENDING is excluded here exactly as it is in the summary — a subscription
  // awaiting payment entitles nothing, and a record page that listed them under
  // a members count that did not would be refused by the engine anyway.
  const where = Prisma.sql`
    p.key = ${query.planKey}
    AND COALESCE(o.currency, '-') = ${query.currency}
    AND s.status <> 'PENDING'
    AND ${org}
  `;

  const [records, totals] = await Promise.all([
    prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT s.id AS "subscriptionId",
             u.email AS "email",
             u.id AS "userId",
             s.status::text AS "status",
             s.source::text AS "source",
             s.starts_at AS "startsAt",
             s.ends_at AS "endsAt",
             s.auto_renew AS "autoRenew",
             COALESCE(o.currency, '-') AS "currency",
             COALESCE(o.total_cents, 0) AS "paidMinor"
        FROM subscriptions s
        JOIN membership_plans p ON p.id = s.plan_id
        JOIN users u ON u.id = s.user_id
        LEFT JOIN orders o ON o.id = s.order_id AND o.paid_at IS NOT NULL
       WHERE ${where}
       ORDER BY s.starts_at DESC, s.id ASC
       OFFSET ${query.skip} LIMIT ${query.take}
    `),
    prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT COUNT(*) AS "total",
             COUNT(*) FILTER (WHERE o.id IS NOT NULL) AS "paying"
        FROM subscriptions s
        JOIN membership_plans p ON p.id = s.plan_id
        LEFT JOIN orders o ON o.id = s.order_id AND o.paid_at IS NOT NULL
       WHERE ${where}
    `),
  ]);

  return {
    records: records.map((r) => ({
      subscriptionId: String(r.subscriptionId),
      email: typeof r.email === "string" ? r.email : "",
      userId: String(r.userId),
      status: String(r.status),
      source: String(r.source),
      startsAt: (r.startsAt as Date).toISOString(),
      endsAt: r.endsAt ? (r.endsAt as Date).toISOString() : null,
      autoRenew: Boolean(r.autoRenew),
      currency: String(r.currency),
      paidMinor: toNumber(r.paidMinor),
    })),
    total: toNumber(totals[0]?.total),
    // Counted over the WHOLE set rather than over the page, because that is the
    // figure the engine compares against the cell (T59.2).
    paying: toNumber(totals[0]?.paying),
  };
}
