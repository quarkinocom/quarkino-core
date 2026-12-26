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
 * Rotate a live token, once and whole (F-014, #205). Null when it was no longer
 * live: another request rotated it, or it was ended.
 *
 * One transaction claims the token, writes its successor and names it on the
 * old row (`replacedByTokenId`, set by nothing else, is what tells "rotated"
 * from "signed out"). So whoever finds the token revoked also finds what
 * replaced it, and whoever ends the chain meanwhile waits on the claimed row and
 * then reaches the successor (`endRefreshTokenChain`): there is no moment at
 * which the chain has a live end that nothing names.
 *
 * The session's push registrations move with it (F-064): they belong to the
 * session, and a rotation is the same session going on under a new row.
 *
 * `beforeCommit` runs with the successor written and not yet visible: what a
 * replay will look for must be there before a replay can see the rotation.
 */
export function rotateRefreshTokenRow(
  id: string,
  successor: CreateRefreshTokenData,
  beforeCommit: (successorId: string) => Promise<void>,
) {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.refreshToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) return null;
    const created = await tx.refreshToken.create({ data: successor });
    await tx.refreshToken.update({ where: { id }, data: { replacedByTokenId: created.id } });
    await tx.pushSubscription.updateMany({
      where: { sessionId: id },
      data: { sessionId: created.id },
    });
    await beforeCommit(created.id);
    return created;
  });
}

/** The reason kept on a session that reuse detection ended (D-014). */
export const ENDED_BY_REUSE = "reuse";

/**
 * End the session a token belongs to, whatever it was rotated into since: the
 * chain is followed forward and its live end is revoked. The id of the token
 * that was live, or null when the session was over already.
 *
 * Of a chain only the last token can be live. A rotation that runs at the same
 * moment holds that row, so the write below waits for it, finds the row already
 * revoked and goes on from what replaced it.
 */
export async function endRefreshTokenChain(
  id: string,
  userId: string,
  endReason?: string,
): Promise<string | null> {
  let from = id;
  for (;;) {
    // One statement for a chain of any length. UNION, not UNION ALL: a corrupted cycle ends too.
    const [end] = await prisma.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE chain AS (
        SELECT "id", "replaced_by_token_id" FROM "refresh_tokens"
         WHERE "id" = ${from} AND "user_id" = ${userId}
        UNION
        SELECT next."id", next."replaced_by_token_id" FROM "refresh_tokens" next
          JOIN chain ON next."id" = chain."replaced_by_token_id"
         WHERE next."user_id" = ${userId}
      )
      SELECT "id" FROM chain WHERE "replaced_by_token_id" IS NULL LIMIT 1`;
    if (!end) return null;
    const { count } = await prisma.refreshToken.updateMany({
      where: { id: end.id, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { revokedAt: new Date(), ...(endReason ? { endReason } : {}) },
    });
    if (count > 0) return end.id;
    const row = await prisma.refreshToken.findUnique({
      where: { id: end.id },
      select: { replacedByTokenId: true },
    });
    if (!row?.replacedByTokenId) return null;
    from = row.replacedByTokenId;
  }
}

/**
 * Close a session that has reached its absolute end (M81 T81.21): its token
 * is made to have expired when the session ended.
 *
 * By its expiry and not by `revokedAt`, on purpose: nobody ended it, it ran
 * out. Expired,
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

/** End every session of a person. `count` is how many were live. */
export function revokeAllRefreshTokensForUser(userId: string): Promise<{ count: number }> {
  return endSessionsOf(userId, null);
}

/**
 * End a person's sessions but one, however often it was rotated since.
 *
 * Until none is left, not once: a rotation under way holds its old row, so the
 * write waits for it and then finds that row revoked, while the successor was not
 * there to be seen when the round began. A session that was refreshing went on
 * after "sign out everywhere". The next round finds the successor.
 */
async function endSessionsOf(userId: string, keepId: string | null): Promise<{ count: number }> {
  let count = 0;
  for (;;) {
    // The kept session is kept with whatever it has been rotated into by now.
    const live = await prisma.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE kept AS (
        SELECT "id", "replaced_by_token_id" FROM "refresh_tokens"
         WHERE "id" = ${keepId}::text AND "user_id" = ${userId}
        UNION
        SELECT next."id", next."replaced_by_token_id" FROM "refresh_tokens" next
          JOIN kept ON next."id" = kept."replaced_by_token_id"
      )
      SELECT "id" FROM "refresh_tokens"
       WHERE "user_id" = ${userId} AND "revoked_at" IS NULL
         AND NOT EXISTS (SELECT 1 FROM kept WHERE kept."id" = "refresh_tokens"."id")`;
    if (live.length === 0) return { count };
    const ended = await prisma.refreshToken.updateMany({
      where: { id: { in: live.map((row) => row.id) }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    count += ended.count;
  }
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

/** Whether this session, live or not, is this user's. */
export async function isRefreshTokenOfUser(id: string, userId: string): Promise<boolean> {
  return (await prisma.refreshToken.count({ where: { id, userId } })) > 0;
}

/** Revoke all of the user's sessions except the one named, whatever that was rotated into since. */
export function revokeOtherRefreshTokensForUser(userId: string, keepSessionId: string | null) {
  return endSessionsOf(userId, keepSessionId);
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
