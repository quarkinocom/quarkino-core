import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

export interface CreateRefreshTokenData {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  ipAddress?: string;
  userAgent?: string;
  /** How the session's tokens travel (M80 T80.11). The column's default is `cookie`. */
  transport?: string;
  deviceId?: string;
  /** When the session began (M81 T81.21): now for a sign-in, the family's own for a rotation. */
  familyStartedAt?: Date;
}

export function createRefreshToken(data: CreateRefreshTokenData) {
  return prisma.refreshToken.create({ data });
}

export function findRefreshTokenByHash(tokenHash: string) {
  return prisma.refreshToken.findUnique({ where: { tokenHash } });
}

/**
 * `replacedByTokenId` is only set during rotation (see token.service.ts) —
 * it's what lets us tell "this was cleanly rotated" apart from "this was
 * revoked directly" (logout), which matters for the theft-detection logic.
 */
/**
 * Take a live token for rotation, once (F-014). True for the one caller whose
 * write found it unrevoked; false for every other.
 */
export async function claimRefreshToken(id: string): Promise<boolean> {
  const { count } = await prisma.refreshToken.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return count === 1;
}

/**
 * Name the token that replaced a claimed one: a replay of it is then theft.
 *
 * The session's push registrations move with it (F-064): they belong to the
 * session, and a rotation is the same session going on under a new row.
 */
export async function linkReplacement(id: string, replacedByTokenId: string) {
  const [linked] = await prisma.$transaction([
    prisma.refreshToken.update({ where: { id }, data: { replacedByTokenId } }),
    prisma.pushSubscription.updateMany({
      where: { sessionId: id },
      data: { sessionId: replacedByTokenId },
    }),
  ]);
  return linked;
}

export function revokeRefreshToken(id: string, replacedByTokenId?: string) {
  return prisma.refreshToken.update({
    where: { id },
    data: {
      revokedAt: new Date(),
      ...(replacedByTokenId ? { replacedByTokenId } : {}),
    },
  });
}

/**
 * Close a session that has reached its absolute end (M81 T81.21): its token
 * is made to have expired when the session ended.
 *
 * By its expiry and not by `revokedAt`, on purpose. A revoked token presented
 * again is read as theft and ends every session the account has; a client
 * that retries a refresh after its session lapsed has stolen nothing. Expired,
 * the token answers `auth.refresh_expired` again, its access token is refused
 * (`sessionIsLive`), and raising or removing the maximum afterwards does not
 * bring the session back. Only a live token is touched, and never to a later
 * time than it already had.
 */
export function expireRefreshToken(id: string, endedAt: Date) {
  return prisma.refreshToken.updateMany({
    where: { id, revokedAt: null, expiresAt: { gt: endedAt } },
    data: { expiresAt: endedAt },
  });
}

export function revokeAllRefreshTokensForUser(userId: string) {
  return prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** A user's active (non-revoked, unexpired) sessions, newest-first (T20.8). */
export async function listActiveRefreshTokensForUserPage(
  userId: string,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.RefreshTokenWhereInput;
    orderBy?: Prisma.RefreshTokenOrderByWithRelationInput[];
  },
) {
  // AND, not a spread (#694): the contract's `where` may carry an `expiresAt`
  // range of its own, and under a merge one of the two keys wins silently — the
  // losing one being `expiresAt: { gt: now }`, which is what makes this list the
  // LIVE sessions rather than every session ever issued.
  const where = {
    AND: [filter ?? {}, { userId, revokedAt: null, expiresAt: { gt: new Date() } }],
  };
  const [rows, total] = await prisma.$transaction([
    prisma.refreshToken.findMany({
      where,
      orderBy: orderBy ?? { createdAt: "desc" },
      select: {
        id: true,
        tokenHash: true,
        ipAddress: true,
        userAgent: true,
        transport: true,
        deviceId: true,
        createdAt: true,
      },
      skip,
      take,
    }),
    prisma.refreshToken.count({ where }),
  ]);
  return { rows, total };
}

/**
 * Revoke one of the user's own active sessions. Scoped by userId so a user can
 * never revoke another's session; the returned count is 0 when the id isn't
 * theirs (or is already revoked) — the caller maps that to a 404.
 */
export function revokeRefreshTokenForUser(id: string, userId: string) {
  return prisma.refreshToken.updateMany({
    where: { id, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/**
 * One row of a chain, whether or not it is still live.
 *
 * The revocation walk needs to READ a row it has just revoked in order to find
 * what replaced it, so this deliberately does not filter on `revokedAt`.
 */
export function findRefreshTokenForUser(id: string, userId: string) {
  return prisma.refreshToken.findFirst({
    where: { id, userId },
    select: { id: true, revokedAt: true, replacedByTokenId: true },
  });
}

/** Revoke all of the user's active sessions except the one whose hash is kept. */
export function revokeOtherRefreshTokensForUser(userId: string, keepSessionId: string | null) {
  return prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) },
    data: { revokedAt: new Date() },
  });
}

/**
 * Is this session still live? (#864)
 *
 * The one question `authenticate` asks that the user row cannot answer. Selects
 * a single column by primary key so the cost added to every authenticated
 * request is an indexed point read, on a path that already does one.
 */
export async function sessionIsLive(id: string): Promise<boolean> {
  const row = await prisma.refreshToken.findUnique({
    where: { id },
    select: { revokedAt: true, expiresAt: true },
  });
  if (!row) return false;
  // Expiry as well as revocation: a chain whose row has aged out is not a
  // session either, and the access token can outlive it at the boundary.
  return row.revokedAt === null && row.expiresAt > new Date();
}
