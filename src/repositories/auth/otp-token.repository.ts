import { prisma } from "../../database/prisma.js";
import { OTP_REQUEST_MAX_PER_WINDOW, OTP_REQUEST_WINDOW_MINUTES } from "../../config/constants.js";

/**
 * Who a code is for: an email address or a phone number, normalised (M80 T80.9).
 * The row keeps it in the column of its kind, so the kind is never a second
 * fact that could disagree with the value.
 */
export interface OtpIdentifier {
  kind: "email" | "phone";
  value: string;
}

const whereIdentifier = (identifier: OtpIdentifier) =>
  identifier.kind === "email" ? { email: identifier.value } : { phone: identifier.value };

/** How many codes were asked for this identifier in the current throttle window. */
export function countRecentOtpRequests(identifier: OtpIdentifier): Promise<number> {
  return prisma.otpToken.count({
    where: {
      ...whereIdentifier(identifier),
      createdAt: { gte: new Date(Date.now() - OTP_REQUEST_WINDOW_MINUTES * 60 * 1000) },
    },
  });
}

export function isOtpRequestLimitReached(recentRequestCount: number): boolean {
  return recentRequestCount >= OTP_REQUEST_MAX_PER_WINDOW;
}

/** When the last code for this identifier was asked for, whatever became of it. */
export async function lastOtpRequestAt(identifier: OtpIdentifier): Promise<Date | null> {
  const row = await prisma.otpToken.findFirst({
    where: { ...whereIdentifier(identifier), purpose: "LOGIN" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return row?.createdAt ?? null;
}

export interface CreateOtpTokenData {
  identifier: OtpIdentifier;
  challengeId: string;
  codeLength: number;
  codeHash: string;
  expiresAt: Date;
  ipAddress?: string;
  userAgent?: string;
}

export function createOtpToken({ identifier, ...data }: CreateOtpTokenData) {
  return prisma.otpToken.create({
    data: {
      ...data,
      ...whereIdentifier(identifier),
      channel: identifier.kind === "email" ? "EMAIL" : "SMS",
      purpose: "LOGIN",
    },
  });
}

/** Most recent, still-valid (unconsumed, unexpired) code for this identifier. */
export function findActiveOtpToken(identifier: OtpIdentifier) {
  return prisma.otpToken.findFirst({
    where: {
      ...whereIdentifier(identifier),
      purpose: "LOGIN",
      consumedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });
}

/** The one code a challenge names, in whatever state it is. */
export function findOtpTokenByChallenge(challengeId: string) {
  return prisma.otpToken.findFirst({ where: { challengeId, purpose: "LOGIN" } });
}

/** What one try at a code came to. */
export type OtpTry = { kind: "locked" } | { kind: "right" } | { kind: "wrong"; attempts: number };

/**
 * One try at a code, counted under a lock on its row (F-023).
 *
 * The count used to be read, compared and THEN raised, so guesses sent in
 * parallel all read the same count and all got compared: a burst of fifty
 * against a limit of five compared fifty. Here the row is locked for the read,
 * the comparison and the raise, so tries are taken one after another and each
 * sees the count the one before it left.
 *
 * A right code raises nothing: the same code presented twice at once (a double
 * submit) is not two attempts (#1018), and which presentation spends it is the
 * consumption's question, not this one's.
 */
export function tryOtpCode(
  id: string,
  maxAttempts: number,
  matches: (codeHash: string) => boolean,
): Promise<OtpTry> {
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ attempts: number; code_hash: string }[]>`
      SELECT "attempts", "code_hash" FROM "otp_tokens" WHERE "id" = ${id} FOR UPDATE`;
    if (!row || row.attempts >= maxAttempts) return { kind: "locked" } as const;
    if (matches(row.code_hash)) return { kind: "right" } as const;
    const updated = await tx.otpToken.update({
      where: { id },
      data: { attempts: { increment: 1 } },
      select: { attempts: true },
    });
    return { kind: "wrong", attempts: updated.attempts } as const;
  });
}

/**
 * Spend a code, once (#1018).
 *
 * Returns `true` for the caller that actually spent it and `false` for anyone
 * who arrived after — including the same person's own retry, which is the point.
 *
 * ## Why this is a claim and not an update
 *
 * `verifyOtp` reads the active token and returns its id; this function used to
 * write `consumedAt` with `where: { id }` and nothing else. Its docblock even
 * explained the split — the caller marks it consumed "since that also needs the
 * resolved User id" — so the read and the write were deliberately in different
 * functions in different modules, with no claim between them.
 *
 * Measured against a returning account: **eight simultaneous verifications of
 * one code produced eight sessions.** Not eight attempts — eight sessions, each
 * with its own refresh token, on an account whose owner received one code.
 * Anyone who can read the code once (a shared screen, a forwarded SMS, a
 * mailbox open on another device) can open as many sessions as they can send
 * requests, and revoking one revokes one.
 *
 * The precondition now travels with the write. `docs/concurrency-contract.md`,
 * idiom A.
 */
export async function consumeOtpToken(id: string, userId: string): Promise<boolean> {
  const spent = await prisma.otpToken.updateMany({
    where: { id, consumedAt: null },
    data: { consumedAt: new Date(), userId },
  });
  return spent.count === 1;
}
