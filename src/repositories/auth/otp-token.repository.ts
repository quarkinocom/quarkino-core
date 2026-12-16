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

export function incrementOtpAttempts(id: string) {
  return prisma.otpToken.update({
    where: { id },
    data: { attempts: { increment: 1 } },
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
