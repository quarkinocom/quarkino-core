import { prisma } from "../../database/prisma.js";
import { sqlForOrg, whereForOrg } from "../../services/authz/scope.js";

/**
 * Bounded, read-only aggregates for the Sales/Orders + Leads/Forms widgets (M19
 * T19.5). Money is integer minor units (`total_cents`) — never floats. Revenue
 * is measured by `paid_at` (when the money settled) and excludes
 * cancelled/refunded orders. Lists are capped; grouped counts are index-backed
 * on `orders(state_key)` / the submission indexes.
 *
 * Since M29 T29.13 "which orders count as revenue" is a question about the
 * state's CATEGORY, not about a list of enum values — a shop that adds
 * `awaiting_pickup` gets it counted without touching a query here (AC12).
 *
 * Every aggregate here takes the acting organisation (M33 T33.5c). A dashboard
 * tile discloses without returning a row: a revenue total, an order count and a
 * "3 unread leads" badge each say something true about rows the viewer may not
 * read. `orderStates` is instance-wide (the workflow is the shop's, not a
 * tenant's), so only the order and submission reads narrow.
 */

/** Categories whose orders count as realised revenue (settled, not reversed). */
const REVENUE_CATEGORIES = ["PROCESSING", "COMPLETED"] as const;

/**
 * States an order can sit in without being an order yet — a DRAFT an operator
 * is still composing (M39 T39.1b). The dashboard counts and lists ORDERS, and a
 * half-built one is neither a sale nor a queue item; showing it would inflate
 * both. Read from `customerVisible`, never from a key literal, so a shop that
 * invents a second internal state is excluded for free.
 */
async function unplacedStateKeys(): Promise<string[]> {
  const states = await prisma.orderState.findMany({
    where: { customerVisible: false },
    select: { key: true },
  });
  return states.map((state) => state.key);
}

/** The state keys in the revenue categories, resolved from the workflow. */
async function revenueStateKeys(): Promise<string[]> {
  const states = await prisma.orderState.findMany({
    where: { category: { in: [...REVENUE_CATEGORIES] } },
    select: { key: true },
  });
  return states.map((state) => state.key);
}

/** Settled revenue (minor units) paid within the window, one total per currency. */
export async function revenueByCurrency(
  since: Date,
  until: Date,
  organizationId: string,
): Promise<Map<string, number>> {
  const rows = await prisma.order.groupBy({
    by: ["currency"],
    _sum: { totalCents: true },
    where: {
      paidAt: { gte: since, lte: until },
      stateKey: { in: await revenueStateKeys() },
      ...whereForOrg("own_org", organizationId),
    },
  });
  return new Map(rows.map((row) => [row.currency, row._sum.totalCents ?? 0]));
}

/** Per-day settled revenue by `paid_at`, per currency; the caller zero-fills gaps. */
export async function revenuePerDayByCurrency(
  since: Date,
  until: Date,
  organizationId: string,
  timeZone: string,
): Promise<Map<string, Map<string, number>>> {
  const keys = await revenueStateKeys();
  if (keys.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ day: string; currency: string; cents: number }[]>`
    SELECT to_char(paid_at AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS day,
           currency, coalesce(sum(total_cents), 0)::bigint AS cents
    FROM orders
    WHERE paid_at IS NOT NULL AND paid_at >= ${since} AND paid_at <= ${until}
      AND state_key = ANY(${keys})
      AND ${sqlForOrg("own_org", organizationId)}
    GROUP BY 1, 2
  `;
  const out = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const days = out.get(row.currency) ?? new Map<string, number>();
    days.set(row.day, Number(row.cents));
    out.set(row.currency, days);
  }
  return out;
}

/** A count per order state, with every configured state present (zeros included). */
export async function ordersByStatus(
  organizationId: string,
): Promise<{ status: string; count: number }[]> {
  const unplaced = await unplacedStateKeys();
  const [grouped, states] = await Promise.all([
    prisma.order.groupBy({
      by: ["stateKey"],
      _count: { _all: true },
      where: {
        ...whereForOrg("own_org", organizationId),
        ...(unplaced.length > 0 ? { stateKey: { notIn: unplaced } } : {}),
      },
    }),
    prisma.orderState.findMany({
      where: { customerVisible: true },
      orderBy: { sortOrder: "asc" },
      select: { key: true },
    }),
  ]);
  const counts = new Map(grouped.map((g) => [g.stateKey, g._count._all]));
  return states.map((state) => ({ status: state.key, count: counts.get(state.key) ?? 0 }));
}

export interface RecentOrder {
  orderNumber: string;
  status: string;
  totalCents: number;
  currency: string;
  /** The order's contact: at least one of the two (#68). */
  email: string | null;
  phone: string | null;
  createdAt: Date;
}

/** The most recent orders, capped. */
export async function recentOrders(limit: number, organizationId: string): Promise<RecentOrder[]> {
  const unplaced = await unplacedStateKeys();
  const rows = await prisma.order.findMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      ...(unplaced.length > 0 ? { stateKey: { notIn: unplaced } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      orderNumber: true,
      stateKey: true,
      totalCents: true,
      currency: true,
      email: true,
      phone: true,
      createdAt: true,
    },
  });
  return rows.map((r) => ({
    orderNumber: r.orderNumber,
    status: r.stateKey,
    totalCents: r.totalCents,
    currency: r.currency,
    email: r.email,
    phone: r.phone,
    createdAt: r.createdAt,
  }));
}

/**
 * The "awaiting fulfillment" queue: paid, but nothing has left us yet — read
 * from the state flags rather than a literal key, so a shop's own
 * pre-dispatch states are counted too.
 */
export async function pendingFulfillmentOrders(organizationId: string): Promise<number> {
  const states = await prisma.orderState.findMany({
    where: { paid: true, fulfilled: false },
    select: { key: true },
  });
  if (states.length === 0) return 0;
  return prisma.order.count({
    where: {
      stateKey: { in: states.map((s) => s.key) },
      ...whereForOrg("own_org", organizationId),
    },
  });
}

/** Unread submission count + the NEW-status lead count. */
export async function leadCounts(
  organizationId: string,
): Promise<{ unread: number; newLeads: number }> {
  const org = whereForOrg("own_org", organizationId);
  const [unread, newLeads] = await Promise.all([
    prisma.formSubmission.count({ where: { isRead: false, ...org } }),
    prisma.formSubmission.count({ where: { status: "NEW", ...org } }),
  ]);
  return { unread, newLeads };
}

/** Per-day submission counts (UTC) by `created_at`; caller zero-fills gaps. */
export async function submissionsPerDay(
  since: Date,
  until: Date,
  organizationId: string,
  timeZone: string,
): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ day: string; count: number }[]>`
    SELECT to_char(created_at AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS day, count(*)::int AS count
    FROM form_submissions
    WHERE created_at >= ${since} AND created_at <= ${until}
      AND ${sqlForOrg("own_org", organizationId)}
    GROUP BY 1
  `;
  return new Map(rows.map((r) => [r.day, Number(r.count)]));
}

export interface RecentLead {
  form: string;
  status: string;
  ipAddress: string | null;
  createdAt: Date;
}

/** The most recent submissions (leads), capped, with the form title + IP. */
export async function recentLeads(limit: number, organizationId: string): Promise<RecentLead[]> {
  const rows = await prisma.formSubmission.findMany({
    where: whereForOrg("own_org", organizationId),
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { status: true, ipAddress: true, createdAt: true, form: { select: { title: true } } },
  });
  return rows.map((r) => ({
    form: r.form.title,
    status: r.status,
    ipAddress: r.ipAddress,
    createdAt: r.createdAt,
  }));
}
