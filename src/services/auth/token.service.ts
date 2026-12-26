import type { FastifyInstance } from "fastify";
import { parseDurationToMs } from "../../utils/duration.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../utils/crypto.js";
import { UnauthorizedError } from "../../utils/app-error.js";
import { currentSessionOrigin, type SessionOrigin } from "../../lib/request-context.js";
import { refreshReuseSeconds, sessionLifetime } from "../settings/auth-settings.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { keepSuccessor, keptSuccessorOf } from "./refresh-reuse.js";
import {
  createRefreshToken,
  endRefreshTokenChain,
  ENDED_BY_REUSE,
  expireRefreshToken,
  findRefreshTokenByHash,
  revokeAllRefreshTokensForUser,
  rotateRefreshTokenRow,
  type CreateRefreshTokenData,
} from "../../repositories/auth/refresh-token.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";

export interface TokenMeta {
  ipAddress?: string;
  userAgent?: string;
  /**
   * How the session travels and from which device (M80 T80.11). Left out by
   * every sign-in path: the request's own answer is used (`acceptSessionTransport`).
   * Stated only by a rotation, which continues the session it rotates.
   */
  origin?: SessionOrigin;
  /**
   * When the session began (M81 T81.21). Left out by every sign-in path: the
   * session begins now. Stated only by a rotation, which continues a family.
   */
  familyStartedAt?: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When a refresh token issued now expires, and when its session ends for good
 * (M81 T81.21).
 *
 * The earlier of "the idle lifetime from now" and "the maximum from the
 * session's start". The idle lifetime is the instance's setting, or what
 * `REFRESH_TOKEN_TTL` says where it never saved one. `absoluteEnd` is null
 * where the instance sets no maximum, which is every instance that never
 * chose one.
 *
 * One function for the sign-in and the rotation, so a session cannot be given
 * one length where it begins and another where it continues.
 */
export async function refreshTokenExpiry(
  fastify: FastifyInstance,
  familyStartedAt: Date,
  now: Date,
): Promise<{ expiresAt: Date; absoluteEnd: Date | null }> {
  const { idleDays, maxDays } = await sessionLifetime();
  const idleMs =
    idleDays === null ? parseDurationToMs(fastify.config.REFRESH_TOKEN_TTL) : idleDays * DAY_MS;
  const idleEnd = new Date(now.getTime() + idleMs);
  if (maxDays === 0) return { expiresAt: idleEnd, absoluteEnd: null };
  const absoluteEnd = new Date(familyStartedAt.getTime() + maxDays * DAY_MS);
  return { expiresAt: absoluteEnd < idleEnd ? absoluteEnd : idleEnd, absoluteEnd };
}

export interface IssuedTokenPair {
  accessToken: string;
  accessTokenMaxAgeSeconds: number;
  refreshToken: string;
  refreshTokenId: string;
  refreshTokenMaxAgeSeconds: number;
}

export async function issueTokenPair(
  fastify: FastifyInstance,
  userId: string,
  meta: TokenMeta,
): Promise<IssuedTokenPair> {
  return (await mintTokenPair(fastify, userId, meta, createRefreshToken))!;
}

/**
 * A new pair, its refresh row written by `store`: on its own for a sign-in, or
 * as the successor of another for a rotation. Null when `store` wrote none.
 */
async function mintTokenPair(
  fastify: FastifyInstance,
  userId: string,
  meta: TokenMeta,
  store: (row: CreateRefreshTokenData, raw: string) => Promise<{ id: string } | null>,
): Promise<IssuedTokenPair | null> {
  const accessTokenTtl = fastify.config.ACCESS_TOKEN_TTL;

  const refreshTokenRaw = generateOpaqueToken();
  const refreshTokenHash = hashOpaqueToken(refreshTokenRaw);
  // One reading of the clock: the family's start, the expiry and the age the
  // client is told are all counted from it.
  const now = new Date();
  const familyStartedAt = meta.familyStartedAt ?? now;
  const { expiresAt } = await refreshTokenExpiry(fastify, familyStartedAt, now);
  const refreshTokenMaxAgeMs = expiresAt.getTime() - now.getTime();

  const origin = meta.origin ?? currentSessionOrigin();

  // 🔴 The refresh row is created FIRST, because the access token now carries
  // its id (#864). The order used to be the other way round and nothing
  // depended on it.
  const refreshTokenRow = await store(
    {
      userId,
      tokenHash: refreshTokenHash,
      expiresAt,
      familyStartedAt,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      transport: origin.transport,
      deviceId: origin.deviceId,
    },
    refreshTokenRaw,
  );
  if (!refreshTokenRow) return null;

  /**
   * 🔴 `sid` is what makes revocation mean something (#864).
   *
   * The access token was `{ userId }` and nothing else — no session id, no
   * version — so `authenticate` could re-load the USER and answer "is this
   * account still allowed in", and had no way to ask "is this SESSION still
   * allowed in". Revoking a session wrote `revokedAt` on a row only
   * `/auth/refresh` ever consulted, so the revoked device kept full access for
   * the remaining life of its access token: up to fifteen minutes of reading
   * the account, the session directory, and the login history — and it could
   * call `revoke-others` and end every legitimate session on the account,
   * turning the owner's response to a compromise into the attacker's last word.
   *
   * @fastify/jwt's `.sign()` is synchronous by default (no async signer is
   * configured), so this deliberately isn't awaited.
   */
  const accessToken = fastify.jwt.sign(
    { userId, sid: refreshTokenRow.id },
    { expiresIn: accessTokenTtl },
  );

  return {
    accessToken,
    accessTokenMaxAgeSeconds: Math.floor(parseDurationToMs(accessTokenTtl) / 1000),
    refreshToken: refreshTokenRaw,
    refreshTokenId: refreshTokenRow.id,
    refreshTokenMaxAgeSeconds: Math.floor(refreshTokenMaxAgeMs / 1000),
  };
}

/**
 * Rotates a refresh token: the presented token is revoked (chained via
 * replacedByTokenId) and a brand new pair is issued.
 *
 * A token that was already ROTATED (it names the token that replaced it) and
 * is presented again is a sign of theft: `answerSpentToken` decides, and ends
 * the session it belongs to, never the person's others (#205, D-014).
 *
 * A token that was ENDED rather than rotated (its owner signed that device
 * out) is only refused (F-013). Read as theft, a signed-out laptop waking up
 * and refreshing signed its owner out.
 */
export async function rotateRefreshToken(
  fastify: FastifyInstance,
  presentedTokenRaw: string,
  meta: TokenMeta,
): Promise<{ userId: string; tokens: IssuedTokenPair }> {
  const presentedHash = hashOpaqueToken(presentedTokenRaw);
  const existing = await findRefreshTokenByHash(presentedHash);

  if (!existing) {
    throw new UnauthorizedError({ messageKey: "auth.refresh_invalid" });
  }

  if (existing.revokedAt) return answerSpentToken(fastify, existing, meta);

  const now = new Date();
  if (existing.expiresAt < now) {
    throw new UnauthorizedError({ messageKey: "auth.refresh_expired" });
  }

  // The session's absolute end (M81 T81.21), asked of the setting as it is
  // NOW. A token issued under the current setting already expires by then and
  // was refused above; this is the token issued before the maximum existed or
  // under a longer one, which is held to the maximum from its session's own
  // start. A token from before the column existed, rotated since, has no
  // recorded start: its own creation time stands in, which is no later than
  // the upgrade.
  //
  // Refused with the key a lapsed session has, because that is what it is,
  // and closed: see `expireRefreshToken` for why by expiry and not by
  // revocation.
  const familyStartedAt =
    existing.familyStartedAt === null ? existing.createdAt : existing.familyStartedAt;
  const { absoluteEnd } = await refreshTokenExpiry(fastify, familyStartedAt, now);
  if (absoluteEnd !== null && absoluteEnd <= now) {
    await expireRefreshToken(existing.id, absoluteEnd);
    throw new UnauthorizedError({ messageKey: "auth.refresh_expired" });
  }

  // One session, one transport (M80 T80.11). A refresh token issued as a
  // cookie is not exchanged for tokens in a body, nor the other way: either
  // would move a session to a place its sign-in never agreed to put it. The
  // answer is the one an unknown token gets, so the refusal says nothing about
  // a token that was presented the wrong way round.
  const presented = currentSessionOrigin();
  if (existing.transport !== presented.transport) {
    throw new UnauthorizedError({ messageKey: "auth.refresh_invalid" });
  }

  // F-016: the account is asked, not only the token. Blocking a user ends their
  // sessions, but a status set any other way (an import, a direct update, a
  // closure) left the chain renewing for ever: guarded requests refused, and
  // the refresh kept minting.
  const user = await findUserById(existing.userId);
  if (!user || user.deletedAt || user.status !== "ACTIVE") {
    await revokeAllRefreshTokensForUser(existing.userId);
    throw new UnauthorizedError({ messageKey: "auth.refresh_invalid" });
  }

  // F-014: the token is claimed and its successor written in one transaction.
  // Checked and then revoked unconditionally, two refreshes at one moment both
  // passed the check and left two living chains.
  const reuse = await refreshReuseSeconds();
  const tokens = await mintTokenPair(
    fastify,
    existing.userId,
    {
      ...meta,
      // The session goes on; it does not begin again.
      familyStartedAt,
      // The device is the one the session was opened on, unless the client names it again.
      origin: {
        transport: presented.transport,
        deviceId: presented.deviceId ?? existing.deviceId ?? undefined,
      },
    },
    (row, refreshToken) =>
      // The successor is kept before the rotation can be seen, so that a replay
      // is never read as theft for want of it.
      rotateRefreshTokenRow(existing.id, row, (refreshTokenId) =>
        keepSuccessor(existing.id, { refreshToken, refreshTokenId }, reuse),
      ),
  );
  if (tokens) return { userId: existing.userId, tokens };

  // Another refresh of the same token won. Two tabs refreshing together is not
  // theft: inside the window this one gets the same successor, and with no
  // window it is refused and nothing is ended.
  const spent = await findRefreshTokenByHash(presentedHash);
  const answered = spent ? await answerWithSuccessor(fastify, spent, meta) : null;
  if (answered) return answered;
  throw new UnauthorizedError({ messageKey: "auth.refresh_invalid" });
}

type RefreshTokenRow = NonNullable<Awaited<ReturnType<typeof findRefreshTokenByHash>>>;

/**
 * A token that is no longer live was presented.
 *
 * Ended by reuse detection: said so, because this is the session's holder (or
 * the thief) finding out (#205). Ended otherwise: invalid. Rotated: answered
 * inside the reuse interval, and after it the session ends (RFC 9700 §4.14.2:
 * the server cannot tell which party presented it, so it revokes the active
 * token). Of the chain, not of the person: their other sessions were signed in
 * by themselves and share no token with this one.
 */
async function answerSpentToken(
  fastify: FastifyInstance,
  spent: RefreshTokenRow,
  meta: TokenMeta,
): Promise<{ userId: string; tokens: IssuedTokenPair }> {
  if (spent.replacedByTokenId === null) {
    throw new UnauthorizedError({
      messageKey:
        spent.endReason === ENDED_BY_REUSE ? "auth.refresh_reused" : "auth.refresh_invalid",
    });
  }
  const answered = await answerWithSuccessor(fastify, spent, meta);
  if (answered) return answered;
  const endedId = await endRefreshTokenChain(spent.id, spent.userId, ENDED_BY_REUSE);
  // Once per session: a replay that finds it over already ends nothing, and a
  // client that keeps asking would fill the log.
  if (endedId) await auditReuse(AuditAction.SessionReuseEnded, spent, endedId, meta);
  throw new UnauthorizedError({ messageKey: "auth.refresh_reused" });
}

/** `successorWithinReuse`, recorded: a thief inside the window is answered too, and must leave a trace. */
async function answerWithSuccessor(
  fastify: FastifyInstance,
  spent: RefreshTokenRow,
  meta: TokenMeta,
): Promise<{ userId: string; tokens: IssuedTokenPair } | null> {
  const answered = await successorWithinReuse(fastify, spent);
  if (answered) {
    await auditReuse(AuditAction.SessionReuseAnswered, spent, answered.tokens.refreshTokenId, meta);
  }
  return answered;
}

const USER_AGENT_MAX = 500;

/**
 * No actor: whoever presented the token proved nothing about who they are. The
 * session is named by its row's id. Never a token, nor its hash.
 */
async function auditReuse(
  action: typeof AuditAction.SessionReuseEnded | typeof AuditAction.SessionReuseAnswered,
  spent: RefreshTokenRow,
  sessionId: string,
  meta: TokenMeta,
): Promise<void> {
  await recordAudit({
    actorId: null,
    action,
    targetType: AuditTargetType.User,
    targetId: spent.userId,
    metadata: {
      sessionId,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent?.slice(0, USER_AGENT_MAX) ?? null,
      rotatedAt: spent.revokedAt?.toISOString() ?? null,
    },
  });
}

/**
 * The successor of a token rotated within the reuse interval, issued again,
 * or null when the replay is to be read as theft.
 *
 * Every condition the rotation itself asks is asked again of the successor:
 * it is still live (not rotated on, not signed out, not expired), it travels
 * the same way as the replay, and the account may still sign in. The window is
 * measured from the rotation (`revokedAt`), and the kept successor must be the
 * row this token names, so only the immediately previous token of a chain is
 * ever answered: an older one names a successor that was itself rotated.
 *
 * The refresh token returned is the successor itself, not a new one; the
 * access token is signed afresh for the same session (`sid`), as every access
 * token of a session is.
 */
async function successorWithinReuse(
  fastify: FastifyInstance,
  replayed: {
    id: string;
    userId: string;
    revokedAt: Date | null;
    replacedByTokenId: string | null;
  },
): Promise<{ userId: string; tokens: IssuedTokenPair } | null> {
  const window = await refreshReuseSeconds();
  if (window <= 0 || !replayed.revokedAt) return null;
  const now = new Date();
  if (now.getTime() - replayed.revokedAt.getTime() > window * 1000) return null;

  const kept = await keptSuccessorOf(replayed.id);
  if (!kept || kept.refreshTokenId !== replayed.replacedByTokenId) return null;
  const successor = await findRefreshTokenByHash(hashOpaqueToken(kept.refreshToken));
  if (
    !successor ||
    successor.id !== kept.refreshTokenId ||
    successor.userId !== replayed.userId ||
    successor.revokedAt ||
    successor.expiresAt <= now ||
    successor.transport !== currentSessionOrigin().transport
  ) {
    return null;
  }
  const user = await findUserById(replayed.userId);
  if (!user || user.deletedAt || user.status !== "ACTIVE") return null;

  const accessTokenTtl = fastify.config.ACCESS_TOKEN_TTL;
  return {
    userId: replayed.userId,
    tokens: {
      accessToken: fastify.jwt.sign(
        { userId: replayed.userId, sid: successor.id },
        { expiresIn: accessTokenTtl },
      ),
      accessTokenMaxAgeSeconds: Math.floor(parseDurationToMs(accessTokenTtl) / 1000),
      refreshToken: kept.refreshToken,
      refreshTokenId: successor.id,
      refreshTokenMaxAgeSeconds: Math.floor((successor.expiresAt.getTime() - now.getTime()) / 1000),
    },
  };
}
