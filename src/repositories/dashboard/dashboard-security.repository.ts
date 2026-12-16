import { prisma } from "../../database/prisma.js";

/**
 * Bounded, read-only aggregates that back the security dashboard widgets
 * (M20 T20.14). Every query is a grouped count or a capped list, index-backed on
 * `login_attempts(created_at)` / `(success, created_at)`; none scans unbounded
 * rows. Day-bucketing is UTC (see `range.ts`). No secret is ever selected.
 */

/** Failed sign-in attempts within the window — the `security.failed_logins` stat. */
export function countFailedLogins(since: Date, until: Date): Promise<number> {
  return prisma.loginAttempt.count({
    where: { success: false, createdAt: { gte: since, lte: until } },
  });
}

/** Per-day failed-login counts (UTC); missing days filled by the caller. */
export async function failedLoginsPerDay(
  since: Date,
  until: Date,
  timeZone: string,
): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ day: string; count: number }[]>`
    SELECT to_char(created_at AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS day, count(*)::int AS count
    FROM login_attempts
    WHERE success = false AND created_at >= ${since} AND created_at <= ${until}
    GROUP BY 1
  `;
  return new Map(rows.map((r) => [r.day, Number(r.count)]));
}

/** Lockout events within the window — the `security.lockouts` stat. */
export function countLockouts(since: Date, until: Date): Promise<number> {
  return prisma.loginAttempt.count({
    where: { failureReason: "locked", createdAt: { gte: since, lte: until } },
  });
}

export interface RecentAttempt {
  email: string;
  ipAddress: string | null;
  userAgent: string | null;
  success: boolean;
  failureReason: string | null;
  method: string;
  context: string;
  at: Date;
}

/** The most recent sign-in attempts (successes AND failures), newest-first, capped. */
export async function recentLoginAttempts(limit: number): Promise<RecentAttempt[]> {
  const rows = await prisma.loginAttempt.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      email: true,
      ipAddress: true,
      userAgent: true,
      success: true,
      failureReason: true,
      method: true,
      context: true,
      createdAt: true,
    },
  });
  return rows.map((r) => ({
    email: r.email,
    ipAddress: r.ipAddress,
    userAgent: r.userAgent,
    success: r.success,
    failureReason: r.failureReason,
    method: r.method,
    context: r.context,
    at: r.createdAt,
  }));
}
