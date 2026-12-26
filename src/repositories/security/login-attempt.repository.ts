import { prisma } from "../../database/prisma.js";
import type { LoginAttempt, Prisma } from "../../generated/prisma/client.js";
import { rateLimitAddress } from "../../services/security/rate-limit-address.js";

/**
 * Persistence for the M20 login-attempt log — a durable, generic trail of every
 * sign-in outcome (success + failure), keyed by email + optional user, with the
 * reason, factor, and context. Backs the admin log API, the soft lockout, the
 * new-device alert, and the security widgets. Never stores a password/secret.
 */

export interface CreateLoginAttemptData {
  email: string;
  userId?: string | null;
  success: boolean;
  failureReason?: string | null;
  method: string;
  context: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  /** Which suspicion signals fired (M64 T64.4 AC 9). Empty when none did. */
  signals?: readonly string[];
}

export function createLoginAttempt(data: CreateLoginAttemptData): Promise<LoginAttempt> {
  return prisma.loginAttempt.create({
    data: {
      email: data.email,
      userId: data.userId ?? null,
      success: data.success,
      failureReason: data.failureReason ?? null,
      method: data.method,
      context: data.context,
      ipAddress: data.ipAddress ?? null,
      userAgent: data.userAgent ?? null,
      signals: [...(data.signals ?? [])],
    },
  });
}

export interface ListLoginAttemptsFilter {
  email?: string;
  userId?: string;
  success?: boolean;
  context?: string;
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  listFilter?: Prisma.LoginAttemptWhereInput;
  orderBy?: Prisma.LoginAttemptOrderByWithRelationInput[];
}

export async function listLoginAttempts(
  filter: ListLoginAttemptsFilter,
): Promise<{ rows: LoginAttempt[]; total: number }> {
  const where: Prisma.LoginAttemptWhereInput = { ...(filter.listFilter ?? {}) };
  if (filter.email !== undefined) where.email = filter.email.trim().toLowerCase();
  if (filter.userId !== undefined) where.userId = filter.userId;
  if (filter.success !== undefined) where.success = filter.success;
  if (filter.context !== undefined) where.context = filter.context;

  const [rows, total] = await Promise.all([
    prisma.loginAttempt.findMany({
      where,
      orderBy: filter.orderBy ?? { createdAt: "desc" },
      skip: filter.skip,
      take: filter.take,
    }),
    prisma.loginAttempt.count({ where }),
  ]);
  return { rows, total };
}

/**
 * 🔒 The failure reasons the soft lockout must NOT count (M64 T64.5 AC 8).
 *
 * A failed SUSPICION challenge is a failure, and it is recorded as one — the
 * log's whole value is that it is precise. What it must never do is feed the
 * lockout on the first factor, because that is a denial-of-service against any
 * account whose email an attacker knows: raise the challenge, fail it a few
 * times, and the owner can no longer sign in with a password that is correct.
 *
 * The lockout still bounds password guessing, which is where guessing happens.
 * A challenge is not a rate limiter, and this constant is where the two stop
 * being confused with each other.
 */
export const NOT_COUNTED_BY_LOCKOUT: readonly string[] = [
  "risk_challenge_failed",
  // F-018: a try refused BECAUSE of the lockout. Counted, it kept the lock
  // closed for as long as somebody kept trying, the owner included: the window
  // never emptied. The lockout ends when the failures that closed it age out.
  "locked",
  // F-022, F-003: the first half of a sign-in whose password (or Google
  // assertion) was right, waiting for a second step or a suspicion code. Not a
  // wrong answer, and counted it locked out the person signing in correctly.
  "twofa_required",
  "risk_challenged",
  // F-020: a wrong or spent sign-in code. Each code has its own limit of tries
  // (`otp.service.ts`), and the address its own counter; counted here as well,
  // a mistyped code would also lock the person's password.
  "otp_failed",
];

/**
 * The reasons that are not a wrong answer at all, so they feed neither the
 * lockout nor the address's abuse counters: the secret presented was right.
 */
export const NOT_A_WRONG_ANSWER: readonly string[] = ["twofa_required", "risk_challenged"];

/**
 * Count failed attempts for an (email, client) since `since`: the lockout's
 * counter. The client is what every per-address limit counts by (#310), an IPv6
 * address by its /64, so a new address of the same prefix is not five more tries.
 * The rows keep the whole address: the grouping is this read's, not the log's.
 */
export async function countRecentFailures(
  email: string,
  ipAddress: string,
  since: Date,
): Promise<number> {
  const client = rateLimitAddress(ipAddress);
  const rows = await prisma.loginAttempt.groupBy({
    by: ["ipAddress"],
    where: {
      email: email.trim().toLowerCase(),
      // Narrowed in the database to what can be this client, decided below. An
      // IPv4 client is also its IPv4-mapped spelling.
      ipAddress: client.endsWith("::/64")
        ? { contains: ":" }
        : { in: [ipAddress, client, `::ffff:${client}`] },
      success: false,
      // 🔴 `notIn` alone would have been a silent hole, and the M20 fixture
      // caught it: `failure_reason` is nullable, and SQL's `NULL NOT IN (…)`
      // is NULL rather than true — so every failure recorded without a reason
      // stopped being counted by the lockout. That is most of them on some
      // paths, and the symptom would have been a lockout that no longer locks.
      OR: [{ failureReason: null }, { failureReason: { notIn: [...NOT_COUNTED_BY_LOCKOUT] } }],
      createdAt: { gte: since },
    },
    _count: { _all: true },
  });
  return rows
    .filter((row) => row.ipAddress !== null && rateLimitAddress(row.ipAddress) === client)
    .reduce((sum, row) => sum + row._count._all, 0);
}

/** Prune the log for GDPR retention — removes attempts strictly older than `cutoff`. */
export function deleteAttemptsOlderThan(cutoff: Date): Promise<Prisma.BatchPayload> {
  return prisma.loginAttempt.deleteMany({ where: { createdAt: { lt: cutoff } } });
}

/**
 * How many successful sign-ins the user already has from a given device
 * (user-agent). Drives first-seen new-device detection (T20.13): a count of 1
 * right after recording a success means this device is brand-new.
 */
export function countSuccessfulAttemptsForDevice(
  userId: string,
  userAgent: string,
): Promise<number> {
  return prisma.loginAttempt.count({ where: { userId, userAgent, success: true } });
}
