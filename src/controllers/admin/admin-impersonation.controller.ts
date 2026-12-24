import { firstNameOf } from "../../services/user/addressee.js";
import { contactAddressOf } from "../../services/notifications/contact-address.js";
import { prisma } from "../../database/prisma.js";
import { notify } from "../../services/notifications/notify.js";
import { shouldNotifyOnSupportAccess } from "../../services/settings/security-settings.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  startImpersonation,
  stopImpersonations,
  type ImpersonationKind,
} from "../../services/auth/impersonation.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { refreshSession } from "../../services/auth/auth.service.js";
import {
  listSessionsForAdmin,
  revokeAllSessionsForAdmin,
  revokeSessionForAdmin,
} from "../../services/security/session.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import { removeSecondFactorForAdmin } from "../../services/security/two-factor.service.js";
import { listSecurityActivityForAdmin } from "../../services/security/activity-feed.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { setAccessCookie, setAuthCookies } from "../../utils/cookies.js";
import { ConflictError, UnauthorizedError } from "../../utils/app-error.js";

/**
 * Starting and stopping a support session (M34 T34.1b).
 *
 * The operator's OWN cookies are left alone. Only `access_token` is replaced,
 * so their refresh token — which lives at `/auth` and is what proves who they
 * really are — survives the visit and is how `stop` gives them back their own
 * session in one call rather than sending the client off to re-authenticate.
 */

export async function postStartImpersonation(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return startVisit(request, reply, "write");
}

/**
 * `POST /admin/users/:id/impersonate/readonly` — the same visit, with no write
 * power at all (M64 T64.1).
 *
 * A route of its own rather than a flag on the one above, and that is the
 * mechanism rather than a style choice. The capability gate runs `onRequest`,
 * before a body exists to read — so a kind carried in the body could not be
 * gated where every other permission in this codebase is gated. Two doors, two
 * grants: which one the operator came through IS the declaration (D64.2), and
 * there is nothing inside the session that could change the answer.
 */
export async function postStartReadOnlyImpersonation(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return startVisit(request, reply, "readonly");
}

async function startVisit(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
  kind: ImpersonationKind,
) {
  const operatorId = request.adminUser!.id;
  const { token, subject } = await startImpersonation(
    request.server,
    operatorId,
    request.params.id,
    kind,
  );

  // Only the access cookie. The refresh cookie stays the operator's.
  setAccessCookie(reply, request.server.config, token.accessToken, token.maxAgeSeconds);

  // Told, or deliberately not told. Either way it is on the row (M34 T34.1d).
  const notified = await notifySupportAccess(subject.id);

  await recordAudit(
    {
      actorId: operatorId,
      action: AuditAction.ImpersonationStart,
      targetType: AuditTargetType.User,
      targetId: subject.id,
      metadata: {
        expiresAt: token.expiresAt.toISOString(),
        // "The customer was not told" is a fact with a reason attached rather
        // than a silence.
        customerNotified: notified,
        // Which KIND of visit this was (M64 T64.1 AC 4). A reviewer reading the
        // log must be able to tell a visit that could change nothing from one
        // that could change almost anything, and the two rows are otherwise
        // identical.
        kind,
      },
      // The row that OPENS the visit names it. Everything after this is written
      // from inside the session and reads the id off the token; this one is the
      // operator's own act, made before the session exists.
      impersonationVisitId: token.visitId,
    },
    request.log,
  );

  return reply.code(200).send({ subject, expiresAt: token.expiresAt.toISOString() });
}

/**
 * `POST /auth/impersonate/stop` — hand the operator back their own session.
 *
 * Not on `/admin`: an impersonated session cannot reach the admin surface at
 * all, so the way out cannot live there either. It reads the operator's identity
 * from the impersonation token itself, which is the only thing the caller is
 * holding.
 */
export async function postStopImpersonation(request: FastifyRequest, reply: FastifyReply) {
  const operatorId = request.impersonatorId;
  if (!operatorId) {
    throw new ConflictError({ messageKey: "auth.this_is_not_a_support_session" });
  }

  // Recorded FIRST. If the marker cannot be written the session has not ended,
  // and returning the operator to their own cookies while the impersonation
  // token stayed alive would be the worst of both.
  if (!(await stopImpersonations(operatorId))) {
    throw new ConflictError({ messageKey: "auth.the_support_session_could_not_be_ended" });
  }

  await recordAudit(
    {
      // The consistent model: `actorId` is who the request RESOLVED as, and
      // `impersonatorId` is who is answerable. Stop is called from inside the
      // support session, so it reads as the customer's request with the
      // operator answerable — the same shape as everything else that happened
      // during the visit. Only START is the operator's own act, because that
      // one is made from their own session.
      actorId: request.user.userId,
      action: AuditAction.ImpersonationStop,
      targetType: AuditTargetType.User,
      targetId: request.user.userId,
    },
    request.log,
  );

  // Give them their own session back in one call. Their refresh cookie was
  // never touched, so this is an ordinary rotation.
  const refreshTokenRaw = request.cookies.refresh_token;
  if (!refreshTokenRaw) {
    // The impersonation is over either way — the marker is written — but there
    // is nothing to restore them to.
    throw new UnauthorizedError({ messageKey: "auth.refresh_missing" });
  }
  const { userId, tokens } = await refreshSession(request.server, refreshTokenRaw, {
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
  });
  if (userId !== operatorId) {
    // The refresh cookie belongs to somebody else than the token says started
    // this. Nothing legitimate produces that.
    throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
  }
  setAuthCookies(reply, request.server.config, tokens);

  return reply.code(200).send({ message: "Support session ended." });
}

/**
 * Tell the customer their account was opened by support — unless the instance
 * has decided otherwise (M34 T34.1d).
 *
 * Returns whether it was sent, so the audit row can record the decision. The
 * notification itself is fire-and-safe: `notify()` never throws, and a support
 * session must not fail to start because a mail server is down.
 */
async function notifySupportAccess(subjectUserId: string): Promise<boolean> {
  if (!(await shouldNotifyOnSupportAccess())) return false;
  const user = await prisma.user.findUnique({
    where: { id: subjectUserId },
    select: { email: true, phone: true, firstName: true, lastName: true },
  });
  if (!user) return false;

  await notify(
    "account.support_access",
    { firstName: firstNameOf(user), at: new Date().toISOString() },
    { user: contactAddressOf(user), dedupeKey: `support-access-${subjectUserId}-${Date.now()}` },
  );
  return true;
}

/**
 * `GET /admin/users/:id/sessions` — where this account is signed in (M34 T34.2a).
 *
 * The read is AUDITED. Knowing where somebody is signed in, from what address,
 * on what device, is the kind of look that should leave a trace — the same
 * reasoning that made a cross-organisation READ auditable in M33 T33.5b.
 */
export async function getUserSessions(
  request: FastifyRequest<{ Params: { id: string }; Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  const result = await listSessionsForAdmin(request.params.id, request.query);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.UserSessionsRead,
      targetType: AuditTargetType.User,
      targetId: request.params.id,
    },
    request.log,
  );
  return reply.code(200).send(result);
}

/**
 * `DELETE /admin/users/:id/sessions/:sessionId` — end one (M34 T34.2b).
 *
 * A session id that is not this user's 404s, exactly as it does on the
 * customer's own endpoint: a 403 would confirm the id exists somewhere, and a
 * revocation surface is a poor place to build an oracle.
 */
export async function deleteUserSession(
  request: FastifyRequest<{ Params: { id: string; sessionId: string } }>,
  reply: FastifyReply,
) {
  const user = await revokeSessionForAdmin(
    request.params.id,
    request.params.sessionId,
    request.adminUser!.id,
  );
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.UserSessionRevoke,
      targetType: AuditTargetType.User,
      targetId: request.params.id,
      metadata: { sessionId: request.params.sessionId },
    },
    request.log,
  );
  return reply.code(200).send({ user, revoked: 1 });
}

/**
 * `POST /admin/users/:id/sessions/revoke-all` — end every one (M34 T34.2b).
 *
 * "Revoke others" has no meaning here: the operator holds none of the
 * customer's sessions to keep, and pretending otherwise would leave one alive
 * with nobody able to say which.
 */
export async function postRevokeAllUserSessions(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const result = await revokeAllSessionsForAdmin(request.params.id, request.adminUser!.id);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.UserSessionsRevokeAll,
      targetType: AuditTargetType.User,
      targetId: request.params.id,
      metadata: { revoked: result.revoked },
    },
    request.log,
  );
  return reply.code(200).send(result);
}

/**
 * `DELETE /admin/users/:id/second-factor` — an operator removes a lost second
 * step (F-277). The audit row is written by the service, with what was there.
 */
export async function deleteUserSecondFactor(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const { user, removed, changed } = await removeSecondFactorForAdmin(
    request.params.id,
    request.adminUser!.id,
    {
      organizationId: request.adminUser!.organization?.id ?? ROOT_ORGANIZATION_ID,
      orgScope: orgScopeFor(request.adminUser!.grants, "users.second_factor.destroy"),
    },
  );
  return reply.code(200).send({ user, removed, changed });
}

/**
 * `GET /admin/users/:id/activity` — the same feed, for an operator (M34 T34.3a).
 *
 * Audited, like the session directory beside it and for the same reason:
 * reading somebody's security history is a look that should leave a trace.
 */
export async function getUserActivity(
  request: FastifyRequest<{ Params: { id: string }; Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const result = await listSecurityActivityForAdmin(request.params.id, request.query, locale);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.UserActivityRead,
      targetType: AuditTargetType.User,
      targetId: request.params.id,
    },
    request.log,
  );
  return reply.code(200).send(result);
}
