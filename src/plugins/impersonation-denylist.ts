import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ForbiddenError } from "../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../services/audit/audit.service.js";

/**
 * What a support session may never do (M34 T34.1c).
 *
 * An impersonation exists so an operator can SEE what a customer sees. The
 * moment it can change the customer's credentials, it stops being a support
 * tool and becomes an account takeover with a nicer name — the operator could
 * lock the owner out of their own account and keep it.
 *
 * ## A prefix, not a list of remembered routes
 *
 * The forgotten route is the vulnerability, so the rule is shaped to make
 * forgetting impossible rather than unlikely: **every mutation under
 * `/me/security` is denied**, with no exemptions. That surface is entirely
 * made of things only the account holder should do — the second factor,
 * passkeys, trusted devices, sessions, and the step-up that would let an
 * operator re-authenticate AS the customer. A route added there next year is
 * covered before it is written.
 *
 * The named routes below are each denied with their reason. Most sit outside
 * the prefixes; those under `/me/profile` predate it and keep their reasons.
 *
 * ## Logging out is denied, and that one is not obvious
 *
 * `POST /auth/logout` revokes the refresh token it is presented with — and
 * during an impersonation that cookie is the OPERATOR's, because starting a
 * visit replaces only the access cookie. So logging out "as the customer" would
 * destroy the operator's own session and leave the impersonation running until
 * its TTL. The way out is `POST /auth/impersonate/stop`, which is why the
 * refusal names it.
 *
 * ## The READ-ONLY visit denies everything (M64 T64.1, D64.1)
 *
 * The header above says the forgotten route is the vulnerability. A read-only
 * visit is that sentence taken to its end: it refuses **every** mutating
 * method, on every route, with **one** named exemption. There is no list to
 * keep, so there is no member to forget — a route written next year is covered
 * before anybody writes it, which is a property an enumeration cannot have at
 * any length.
 *
 * The two rules are not alternatives and neither replaces the other. An
 * ordinary visit is denied a named set; a read-only visit is denied everything.
 *
 * ### The one exemption, and why it is not the start of a list
 *
 * `POST /auth/impersonate/stop` is a mutation, and it is the way out. A
 * read-only visit that could not be stopped would be a trap: the operator would
 * sit inside it until the TTL expired, and the safest kind of visit would be
 * the most unpleasant one to start. It is named here with its reason rather
 * than discovered later — and a second exemption is a design change, not a fix,
 * because the moment there are two the rule is an enumeration again.
 */

export interface DeniedRoute {
  method: string;
  /** The route PATTERN, as Fastify knows it (`/me/security/webauthn/:id`). */
  url: string;
  reason: string;
}

/**
 * Every mutation beneath these is denied, whatever it is called.
 *
 * `/me/identities` and `/me/profile` joined `/me/security` after a visit was
 * found able to remove a customer's sign-in identity and to confirm or cancel
 * their phone change (F-010): three routes nobody had named, which is the
 * failure the prefix rule exists to make impossible. Both surfaces are the
 * identity the account signs in and recovers with. The contact numbers under
 * `/me/phones` are not (`user-phone.service.ts` never touches `User.phone`).
 */
export const DENIED_PREFIXES: readonly string[] = ["/me/security", "/me/identities", "/me/profile"];

const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

/** The routes outside the prefixes, each named deliberately. */
export const DENIED_ROUTES: readonly DeniedRoute[] = [
  {
    method: "PATCH",
    url: "/me/profile",
    reason:
      "the profile is where the identity lives. It writes `phone`, which since T34.4b is a " +
      "SIGN-IN identifier — an operator who could set it could then sign in as the customer " +
      "through the front door, long after the visit ended.",
  },
  {
    method: "POST",
    url: "/me/profile/email",
    reason:
      "email is the recovery channel, and moving it is how an account is kept rather than " +
      "supported (T34.6b). Unreachable in practice — the route is behind a fresh step-up an " +
      "impersonated session cannot produce — and named anyway, because a wall that happens to " +
      "hold is not the same as a rule that says no.",
  },
  {
    method: "DELETE",
    url: "/me/profile/email",
    reason:
      "cancelling a change the account holder started is a decision about their identity, and " +
      "the operator is not the one making it. A customer who wants it stopped can stop it — the " +
      "current address still signs them in, which is the whole point of the pending state.",
  },
  {
    method: "PUT",
    url: "/me/profile/public",
    reason:
      "the public profile is the person's own face on the storefront. Publishing under somebody " +
      "else's identity is not support.",
  },
  {
    method: "POST",
    url: "/me/data-export",
    reason:
      "a support session must never be able to ask for a copy of the customer's whole account " +
      "(#547). It is the largest single act of exfiltration this API can perform, and an " +
      "operator who wanted it for a legitimate reason has the admin surface and an audit trail " +
      "to do it on the record instead. The READ beside it stays open — a status is not data.",
  },
  {
    method: "POST",
    url: "/auth/logout",
    reason:
      "it revokes the refresh token it is presented with, and during a visit that cookie is the " +
      "OPERATOR's — logging out 'as the customer' would destroy the operator's own session and " +
      "leave the impersonation running. `POST /auth/impersonate/stop` is the way out.",
  },
  {
    method: "POST",
    url: "/auth/logout-all",
    reason: "ending every session the customer has is a hostile act, not a diagnostic one.",
  },
  {
    method: "POST",
    url: "/admin/users/:id/impersonate",
    reason:
      "no nested impersonation. Unreachable today — an impersonated session is refused at /admin " +
      "outright — and named here anyway, so the property survives that rule being relaxed.",
  },
];

/**
 * The single mutation a read-only visit may still make (M64 T64.1 AC 6).
 *
 * One entry, and it is the exit. See the header for why it is not the start of
 * a list.
 */
export const READ_ONLY_EXEMPT: DeniedRoute = {
  method: "POST",
  url: "/auth/impersonate/stop",
  reason:
    "it is the way OUT. A read-only visit that cannot be ended is a trap, and the safest kind " +
    "of session would then be the one an operator most avoids starting. It writes nothing of " +
    "the customer's: it records a stop marker against the OPERATOR and hands them back their " +
    "own cookies.",
};

/**
 * Is this route closed to a READ-ONLY visit (M64 T64.1)?
 *
 * By METHOD, with no route list at all. Everything that mutates is refused
 * except the exit — the whole rule is these three lines, which is the point.
 */
export function isDeniedForReadOnlyImpersonation(method: string, url: string): boolean {
  const verb = method.toUpperCase();
  if (!MUTATING.has(verb)) return false; // a read-only visit READS exactly as an ordinary one does
  return !(verb === READ_ONLY_EXEMPT.method && url === READ_ONLY_EXEMPT.url);
}

/** Is this route closed to an impersonated session? */
export function isDeniedForImpersonation(method: string, url: string): boolean {
  const verb = method.toUpperCase();
  if (!MUTATING.has(verb)) return false; // a support session may READ anything the customer can
  if (DENIED_PREFIXES.some((prefix) => url === prefix || url.startsWith(`${prefix}/`))) return true;
  return DENIED_ROUTES.some((route) => route.method === verb && route.url === url);
}

/**
 * The hook.
 *
 * `onRequest`, and it verifies the token itself rather than reading
 * `request.impersonatorId`. Two reasons, and both matter: an instance-level
 * `onRequest` runs BEFORE a route's own guards, so the field is not populated
 * yet; and refusing here means refusing before the body is parsed or validated,
 * which is the same reasoning BUG-AUTH-01 settled for the capability gate.
 *
 * A refusal is AUDITED with both identities. An attempt to change a customer's
 * credentials from a support session is exactly the event somebody would want to
 * find later, and a refusal that left no trace would be the quietest possible
 * record of it.
 */
export function buildImpersonationDenylist(_fastify: FastifyInstance) {
  return async function impersonationDenylist(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const url = request.routeOptions?.url ?? request.url;
    // Either rule can close this request, and which one applies depends on the
    // kind of visit — which is in the token, so the token is read whenever
    // either rule might bite.
    const deniedForAny = isDeniedForImpersonation(request.method, url);
    const deniedForReadOnly = isDeniedForReadOnlyImpersonation(request.method, url);
    if (!deniedForAny && !deniedForReadOnly) return;

    // The token is read the way the guards read it (F-011): the Authorization
    // header or the cookie. Read from the cookie only, a visit that sent its
    // token as `Bearer` walked past this list and the read-only rule, while the
    // guards accepted the same token from the header.
    let payload: {
      userId?: string;
      impersonatorId?: string;
      readOnly?: boolean;
      visitId?: string;
    };
    try {
      payload = await request.jwtVerify();
    } catch {
      return; // none, invalid or expired — let the route's guard answer
    }
    if (!payload.impersonatorId) return;
    const readOnly = payload.readOnly === true;
    // The everything-rule belongs to the read-only kind alone. An ordinary
    // visit is bound by the named set and nothing more, which is AC 5: this
    // task changes nothing for the visits that already existed.
    if (!deniedForAny && !readOnly) return;

    await recordAudit(
      {
        // Both identities, in the shape every other row inside a visit uses:
        // the account the request resolved as, and the operator answerable for
        // it. The hook runs before the auth guards fill the request context, so
        // the impersonator is passed explicitly here rather than read from it.
        actorId: payload.userId ?? null,
        impersonatorId: payload.impersonatorId,
        // And the VISIT, for the same reason and from the same place (M64
        // T64.2). This hook runs before the guards fill the request context, so
        // there is nothing to read it from — and a refusal that fell outside
        // every visit would be missing from the one review that most wants it:
        // an attempt to change a customer's credentials from a support session.
        impersonationVisitId: payload.visitId ?? null,
        action: AuditAction.ImpersonationDenied,
        targetType: AuditTargetType.User,
        targetId: payload.userId ?? null,
        // The kind is on the row, because "a read-only visit tried to write" and
        // "an ordinary visit touched the denylist" are different events, and a
        // reviewer reading the log later has no other way to tell them apart.
        metadata: { method: request.method, route: url, readOnly },
      },
      request.log,
    );
    throw new ForbiddenError({ messageKey: "auth.a_support_session_may_not_do_this" });
  };
}
