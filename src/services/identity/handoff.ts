import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import {
  createSessionHandoff as storeSessionHandoff,
  spendSessionHandoff,
} from "../../repositories/identity/session-handoff.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { ForbiddenError, UnauthorizedError } from "../../utils/app-error.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../utils/crypto.js";
import { toAuthenticatedUser } from "../../utils/user-view.js";
import type { AuthenticatedUser } from "../../models/auth/auth.types.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { accountMaySignIn } from "../auth/sign-in-gate.js";
import { holdsARole } from "../authz/role-holder.js";
import { prisma } from "../../database/prisma.js";
import { issueTokenPair, type IssuedTokenPair, type TokenMeta } from "../auth/token.service.js";
import { isTrustedDevice } from "../security/trusted-device.service.js";
import {
  mintTwoFactorChallenge,
  userRequiresSecondFactor,
  type TwoFactorChallenge,
} from "../security/two-factor-login.service.js";

/**
 * The session hand-off (M81 T81.11): a single-use code a module asks for on
 * behalf of a person it has verified, and a client exchanges for a session of
 * that person. It is how a link sent into a messenger opens the web dashboard
 * signed in.
 *
 * The shape is OAuth's authorization code (RFC 6749 §4.1.2), for its reasons:
 * the code travels through a place that keeps what passes (a chat history, a
 * link preview, a browser's address bar), so it is short-lived, spent by its
 * first exchange, and worth nothing afterwards. It is 48 random bytes, so it
 * is not guessed; only its SHA-256 is stored, as a refresh token's is, so a
 * read of the table opens no session.
 *
 * ## 🔒 Not for an account that holds a role (M81 review A5)
 *
 * The hand-off turns a module's word into a WEB session. For a customer that
 * is the dashboard. For an operator it would be the panel, opened by a link in
 * a chat history: the door with the most behind it, by the proof with the
 * least in it. So an account that holds a role (`holdsARole`: the panel's
 * door, or any role assignment) is issued no code, and a code issued before
 * the role was granted buys nothing. An operator signs in to the web by the
 * door built for operators. What an operator does INSIDE the chat is not
 * this: the bot acts for them there, with whatever a module's handler allows.
 */

export const HANDOFF_DEFAULT_TTL_SECONDS = 120;
/** RFC 6749 §4.1.2 recommends at most ten minutes for a code of this kind. */
export const HANDOFF_MAX_TTL_SECONDS = 600;
const HANDOFF_MIN_TTL_SECONDS = 10;

/**
 * One answer for a spent, a lapsed and an unknown code, for an account that
 * may not sign in, and for one that holds a role.
 */
const invalid = () => new UnauthorizedError({ messageKey: "auth.handoff_invalid" });

function ttlOf(asked: number | undefined): number {
  if (asked === undefined) return HANDOFF_DEFAULT_TTL_SECONDS;
  if (!Number.isFinite(asked)) return HANDOFF_DEFAULT_TTL_SECONDS;
  return Math.min(HANDOFF_MAX_TTL_SECONDS, Math.max(HANDOFF_MIN_TTL_SECONDS, Math.floor(asked)));
}

/**
 * Issue a code for a session of this person. The code is answered here and
 * nowhere else: it is in no row and in no log line.
 *
 * 🔒 The caller vouches that the person it will hand the code to is `userId`,
 * as for every function of `identityApi`.
 */
export async function createSessionHandoff(
  userId: string,
  options: { ttlSeconds?: number; logger?: FastifyBaseLogger } = {},
): Promise<{ code: string }> {
  const user = await findUserById(userId);
  if (!user || !accountMaySignIn(user, "customer")) {
    throw new ForbiddenError({ messageKey: "identity.account_disabled" });
  }
  // Its own key: the module tells the operator why no link came, and "this
  // account cannot be used" would send them to ask who disabled it.
  if (await holdsARole(prisma, [user])) {
    throw new ForbiddenError({ messageKey: "identity.handoff_role_holder" });
  }
  const code = generateOpaqueToken();
  const ttlSeconds = ttlOf(options.ttlSeconds);
  const row = await storeSessionHandoff({
    userId,
    codeHash: hashOpaqueToken(code),
    expiresAt: new Date(Date.now() + ttlSeconds * 1000),
  });
  await recordAudit(
    {
      actorId: userId,
      action: AuditAction.IdentityHandoffIssued,
      targetType: AuditTargetType.User,
      targetId: userId,
      metadata: { handoffId: row.id, ttlSeconds },
    },
    options.logger,
  );
  return { code };
}

export interface ExchangeHandoffParams {
  code: string;
  ipAddress?: string;
  userAgent?: string;
  /** The `trusted_device` cookie value, if any: it skips only the second step. */
  trustedDeviceToken?: string;
}

export interface ExchangedHandoff {
  user: AuthenticatedUser;
  tokens: IssuedTokenPair;
}

/**
 * Exchange a code for a session, once.
 *
 * The order is the OTP door's (#1018, #835): the code is SPENT first, by one
 * conditional write, and eligibility is asked afterwards, so a refusal leaves
 * no live code behind and a disabled account is answered exactly as a wrong
 * code is. Then the second factor, as at every other first factor: the code
 * proves the module's word and nothing the person knows.
 */
export async function exchangeSessionHandoff(
  fastify: FastifyInstance,
  params: ExchangeHandoffParams,
): Promise<ExchangedHandoff | TwoFactorChallenge> {
  const spent = await spendSessionHandoff(hashOpaqueToken(params.code), new Date());
  if (!spent) throw invalid();

  const user = await findUserById(spent.userId);
  if (!user || !accountMaySignIn(user, "customer")) throw invalid();
  // Asked again here, after the code is spent: a role granted between the
  // issue and the exchange must not ride in on a code a customer was given
  // (M81 review A5). The one answer, like every refusal at this door.
  if (await holdsARole(prisma, [user])) throw invalid();

  await recordAudit(
    {
      actorId: user.id,
      action: AuditAction.IdentityHandoffUsed,
      targetType: AuditTargetType.User,
      targetId: user.id,
      metadata: { handoffId: spent.id },
    },
    fastify.log,
  );

  if (await userRequiresSecondFactor(user)) {
    const trusted = await isTrustedDevice(user.id, params.trustedDeviceToken);
    if (!trusted) {
      return {
        twoFactorRequired: true,
        challengeToken: mintTwoFactorChallenge(fastify, user.id, "customer"),
      };
    }
  }

  const meta: TokenMeta = { ipAddress: params.ipAddress, userAgent: params.userAgent };
  const tokens = await issueTokenPair(fastify, user.id, meta);
  return { user: toAuthenticatedUser(user), tokens };
}
