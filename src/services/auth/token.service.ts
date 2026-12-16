import type { FastifyInstance } from "fastify";
import { parseDurationToMs } from "../../utils/duration.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../utils/crypto.js";
import { UnauthorizedError } from "../../utils/app-error.js";
import { currentSessionOrigin, type SessionOrigin } from "../../lib/request-context.js";
import { sessionLifetime } from "../settings/auth-settings.js";
import {
  createRefreshToken,
  expireRefreshToken,
  findRefreshTokenByHash,
  revokeAllRefreshTokensForUser,
  revokeRefreshToken,
} from "../../repositories/auth/refresh-token.repository.js";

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
  const refreshTokenRow = await createRefreshToken({
    userId,
    tokenHash: refreshTokenHash,
    expiresAt,
    familyStartedAt,
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    transport: origin.transport,
    deviceId: origin.deviceId,
  });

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
 * If the presented token hashes to a row that's already revoked, that's a
 * strong signal of theft — a previously-rotated (and therefore no longer
 * valid) token being replayed by someone who intercepted it earlier. Every
 * active refresh token for that user is revoked immediately as a precaution,
 * forcing a fresh login on every device.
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

  if (existing.revokedAt) {
    await revokeAllRefreshTokensForUser(existing.userId);
    throw new UnauthorizedError({ messageKey: "auth.refresh_reused" });
  }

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

  const tokens = await issueTokenPair(fastify, existing.userId, {
    ...meta,
    // The session goes on; it does not begin again.
    familyStartedAt,
    // The device is the one the session was opened on, unless the client names it again.
    origin: {
      transport: presented.transport,
      deviceId: presented.deviceId ?? existing.deviceId ?? undefined,
    },
  });
  await revokeRefreshToken(existing.id, tokens.refreshTokenId);

  return { userId: existing.userId, tokens };
}
