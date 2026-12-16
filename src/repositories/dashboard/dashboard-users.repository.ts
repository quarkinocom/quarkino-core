import { prisma } from "../../database/prisma.js";

/**
 * Bounded, read-only aggregates that back the Users & Security widgets (M19
 * T19.3). Every query is a grouped count or a capped list, index-backed on
 * `users(created_at)` / `refresh_tokens(user_id)`; none scans unbounded rows.
 * Day-bucketing is UTC (see `range.ts`). No password hash or token value is ever
 * selected.
 */

export type UserCountScope = "ADMIN" | "CUSTOMER" | "all";

/** New (non-deleted) customers created within the window — for the stat + delta. */
export function countSignups(since: Date, until: Date): Promise<number> {
  return prisma.user.count({
    where: { role: "CUSTOMER", deletedAt: null, createdAt: { gte: since, lte: until } },
  });
}

/** Per-day signup counts (UTC) within the window; missing days are filled by the caller. */
export async function signupsPerDay(
  since: Date,
  until: Date,
  timeZone: string,
): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ day: string; count: number }[]>`
    SELECT to_char(created_at AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS day, count(*)::int AS count
    FROM users
    WHERE role = 'CUSTOMER' AND deleted_at IS NULL
      AND created_at >= ${since} AND created_at <= ${until}
    GROUP BY 1
  `;
  return new Map(rows.map((r) => [r.day, Number(r.count)]));
}

/** A single user count scoped by role (the `users.count` widget's config option). */
export function countUsers(scope: UserCountScope): Promise<number> {
  const where =
    scope === "all"
      ? { deletedAt: null }
      : { deletedAt: null, role: scope === "ADMIN" ? ("ADMIN" as const) : ("CUSTOMER" as const) };
  return prisma.user.count({ where });
}

export interface UserTotals {
  total: number;
  active: number;
  admins: number;
}

/** Total / active / admin counts at a glance (non-deleted). */
export async function userTotals(): Promise<UserTotals> {
  const [total, active, admins] = await Promise.all([
    prisma.user.count({ where: { deletedAt: null } }),
    prisma.user.count({ where: { deletedAt: null, status: "ACTIVE" } }),
    prisma.user.count({ where: { deletedAt: null, role: "ADMIN" } }),
  ]);
  return { total, active, admins };
}

export interface RecentSignup {
  id: string;
  name: string | null;
  email: string | null;
  createdAt: Date;
}

/** The newest non-deleted customer signups, capped. */
export async function recentSignups(limit: number): Promise<RecentSignup[]> {
  const rows = await prisma.user.findMany({
    where: { role: "CUSTOMER", deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, firstName: true, lastName: true, email: true, createdAt: true },
  });
  return rows.map((r) => ({
    id: r.id,
    name: [r.firstName, r.lastName].filter(Boolean).join(" ") || null,
    email: r.email,
    createdAt: r.createdAt,
  }));
}

export interface RecentLogin {
  email: string | null;
  name: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  at: Date;
}

/**
 * The most recent logins across accounts — a login mints a refresh-token row, so
 * these rows carry the IP + device + time the owner asked for. Never selects the
 * token hash.
 */
export async function recentLogins(limit: number): Promise<RecentLogin[]> {
  const rows = await prisma.refreshToken.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      ipAddress: true,
      userAgent: true,
      createdAt: true,
      user: { select: { email: true, firstName: true, lastName: true } },
    },
  });
  return rows.map((r) => ({
    email: r.user.email,
    name: [r.user.firstName, r.user.lastName].filter(Boolean).join(" ") || null,
    ipAddress: r.ipAddress,
    userAgent: r.userAgent,
    at: r.createdAt,
  }));
}

export interface MyAccountSummary {
  lastLoginAt: Date | null;
  activeSessions: number;
  sessions: { ipAddress: string | null; userAgent: string | null; at: Date }[];
}

/** The acting admin's OWN last login + active sessions (self-scoped; never another admin's). */
export async function myAccountSummary(
  adminId: string,
  now: Date,
  limit: number,
): Promise<MyAccountSummary> {
  const [user, sessions] = await Promise.all([
    prisma.user.findUnique({ where: { id: adminId }, select: { lastLoginAt: true } }),
    prisma.refreshToken.findMany({
      where: { userId: adminId, revokedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { ipAddress: true, userAgent: true, createdAt: true },
    }),
  ]);
  return {
    lastLoginAt: user?.lastLoginAt ?? null,
    activeSessions: sessions.length,
    sessions: sessions.map((s) => ({
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
      at: s.createdAt,
    })),
  };
}
