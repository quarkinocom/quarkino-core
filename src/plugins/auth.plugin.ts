import {
  beginVisitReads,
  setRequestActor,
  setRequestOrganization,
  setRequestReader,
  setRequestImpersonationVisit,
  setRequestImpersonator,
} from "../lib/request-context.js";
import { resolveRequestLocale } from "../i18n/request-locale.js";
import { opensAccounts } from "../services/authz/admin-access.js";
import { isImpersonationLive } from "../lib/cache/impersonation-cache.js";
import {
  IMPERSONATION_PERMISSION_FOR,
  type ImpersonationKind,
} from "../services/auth/impersonation.service.js";
import fastifyCookie from "@fastify/cookie";
import { prisma } from "../database/prisma.js";
import fastifyJwt from "@fastify/jwt";
import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { findUserById } from "../repositories/user/user.repository.js";
import { sessionIsLive } from "../repositories/auth/refresh-token.repository.js";
import {
  ForbiddenError,
  PasswordChangeRequiredError,
  BadRequestError,
  UnauthorizedError,
} from "../utils/app-error.js";
import type { AnyCapability, CapabilitySet } from "../services/authz/capabilities.js";
import {
  composedCapabilities,
  isKnownCapability,
  type CapabilityDeclaration,
} from "../services/authz/capability-registry.js";
import { assertGuardsReachable, type DeclaredCapability } from "../services/authz/guard-reach.js";
import type { Composition } from "../modules/composed.js";
import {
  parseScopedCapability,
  resolveScopedCapabilities,
} from "../services/authz/capability-resolver.js";

import { liveGrantFilter } from "../services/authz/grant-expiry.js";
import {
  scopedCapabilitiesForContext,
  pickActingOrganization,
  requestedOrganizationKey,
  type ActingOrganization,
} from "../services/organization/acting-organization.js";
import {
  resolveMemberships,
  type ResolvedMembership,
} from "../services/organization/membership.service.js";
import { instanceSpeakerOf, refusesAsker, type Asker } from "./instance-guard.js";
import type { NavGroupDefinition, NavItemPlacement } from "../services/admin-nav/types.js";
import { routeAuthorizationOf } from "../services/authz/route-authorization.js";
import { assertDeclaredPermissions, permissionGranted } from "../services/authz/catalog.js";
import { resolvePermissions, scopedPermissionsFor } from "../services/authz/permission-resolver.js";

export interface AdminIdentity {
  id: string;
  /** Null for an account the instance does not require an email of (M80 T80.16). */
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  /**
   * What this admin may do, resolved ONCE per request from their role rows
   * (M33 T33.1e). Every gate and every service reads this same set, so nothing
   * below the plugin can reach a different verdict than the gate above it.
   */
  capabilities: CapabilitySet;
  /**
   * The same rights expanded to PERMISSIONS, each carrying the scope its role
   * attached (#989) — `users.view`, or `users.view:all_orgs`.
   *
   * 🔴 This exists because ten-odd call sites were asking a permission question
   * in the capability vocabulary: `orgScopeFor(admin.grants, "users.view")`
   * hands `parseGrant` the string `users:manage`, which reads `manage` as the
   * suffix and discards it, and `grantCovers("users:manage", "users.view")` is
   * false in any case. So those sites answered `own_org` for every caller and
   * every permission, and would have gone on doing so even once the suffixes
   * became grantable. The two vocabularies look alike and are not
   * interchangeable; the fix is to carry both and let a signature say which it
   * wants.
   *
   * Expanded once here rather than per call, which is also what `requirePermission`
   * and the impersonation check were each doing separately.
   */
  grants: readonly string[];
  /**
   * The ids of the roles this admin holds. Data-shaped surfaces use it — a
   * ROLE-scoped saved view is shared with people who hold a role in common with
   * its owner — never for an authorisation decision, which `capabilities`
   * answers.
   */
  roleIds: readonly string[];
  /** The keys of those roles, for display and for the data-shaped surfaces. */
  roleKeys: string[];
  /** Site language preference (M27; `User.locale`). Feeds locale negotiation. */
  preferredLocale: string | null;
  /** Admin panel language (M27 T27.10). Wins over `preferredLocale` on `/admin/*`. */
  panelLocale: string | null;
  /**
   * The organisation this request acts as (M33 T33.4b). Never null: an absent
   * header resolves to root, which is what every request meant before
   * organisations existed.
   */
  organization: ActingOrganization;
  /** Every organisation this account belongs to, with the organisation's status applied. */
  memberships: readonly ResolvedMembership[];
}

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /**
     * Whether an operation, `POST /admin/roles`, refuses somebody as not
     * speaking for the instance: asked of the guard on its route
     * (`instance-guard.ts`), for the menu.
     */
    adminOperations: {
      refuses: (operation: string, asker: Asker) => boolean;
    };
    authenticateAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    authenticateOptional: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /**
     * Returns an onRequest hook that 403s unless the (already-authenticated)
     * admin's role grants `capability`. Register it AFTER `authenticateAdmin` so
     * `request.adminUser` is populated.
     */
    /**
     * The permission-shaped gate (M33 T33.2b). Same position in the lifecycle as
     * `requireCapability`, and the same 403 — what changes is the vocabulary:
     * `orders.process` instead of `orders:manage`, so least privilege becomes
     * expressible rather than theoretical.
     */
    requirePermission: (
      permission: string,
      endpoint?: string,
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireCapability: (
      capability: AnyCapability,
      endpoint?: string,
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /**
     * The supervisory gate (#560). Returns a **preHandler** hook that 403s when
     * the caller names somebody OTHER than themselves in `?createdBy=` or
     * `?ownerId=` without holding `supervision.list`.
     *
     * A `preHandler` and not an `onRequest`, deliberately: `request.query` is
     * unvalidated at `onRequest`, so `?createdBy[]=x` arrives as an array, is
     * not a string, and would slip past a naive check — and then ajv's
     * `coerceTypes` would turn the single-element array into the string the
     * handler filters by. Running after validation means the gate reads exactly
     * what the handler will.
     */
    requireSupervisionToNameAnother: (
      endpoint: string,
      /**
       * Parameters that name a CUSTOMER and not a colleague, so naming another
       * is no supervision (F-517): the order list's `ownerId`, "everything this
       * customer bought", is the ordinary support question.
       */
      options?: { freeToNameOthers?: readonly ("createdBy" | "ownerId")[] },
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    // Populated by authenticateAdmin so handlers get the verified admin
    // record without a second DB round-trip.
    adminUser?: AdminIdentity;
    // Populated by authenticateOptional: the user id if a valid token was
    // present, otherwise undefined (the request proceeds as a guest).
    authUserId?: string;
    // M34 T34.1a — set when the session is an operator acting AS this user.
    // The request still resolves as the customer in every other respect; this
    // is who is answerable for it.
    impersonatorId?: string;
    // M64 T64.1 — true when the visit was started as the READ-ONLY kind. Read
    // straight off the verified token, like `impersonatorId` above, so nothing
    // downstream has to be told and nothing can forget to ask.
    impersonationReadOnly?: boolean;
    // The authenticated customer's stored site language (M27 T27.2), stashed by
    // the auth guards so locale negotiation needs no extra DB round-trip.
    userLocale?: string;
    // The locale resolved for this request (M27 T27.2), memoized once.
    localeCode?: string;
  }
}

/** Purpose tags carried by short-lived, non-session tokens (challenges). */
type TokenPurpose = "2fa" | "webauthn-reg" | "webauthn-auth" | "step-up";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    // `purpose` is set only on the short-lived challenge tokens (2FA login,
    // WebAuthn reg/auth, step-up). A normal access token omits it; the guards
    // below reject any token carrying a purpose, so a challenge can never act as
    // a session. `challenge`/`ctx` are challenge-specific payload extras.
    payload: {
      userId: string;
      purpose?: TokenPurpose;
      ctx?: "admin" | "customer";
      challenge?: string;
      /**
       * M64 T64.5 — this 2FA challenge was raised by SUSPICION, not by policy.
       *
       * It changes two things and both are refusals rather than grants: an
       * emailed code may satisfy it (for an account with no second factor), and
       * the soft lockout does not apply, because a challenge nobody asked for
       * must not be able to lock somebody out of their own account.
       */
      risk?: boolean;
      /**
       * M34 T34.1a — the operator acting as `userId`. A NAME, like `userId`
       * itself: it says who is answerable for the request, never what they may
       * do. The M33 T33.4d rule is unchanged.
       */
      impersonatorId?: string;
      /**
       * M64 T64.1 — written only on the READ-ONLY kind, and only as `true`.
       * Its absence is a writing visit, which is what every token minted
       * before M64 is: the new claim cannot be removed to gain power, only to
       * lose the one thing it says.
       */
      readOnly?: boolean;
      /** M64 T64.2 — which visit this is. Minted at start; see the service. */
      visitId?: string;
      /**
       * #838 — the challenge's own identity, so it can be SPENT.
       *
       * Without it two challenges for one user were indistinguishable, and a
       * challenge was indistinguishable from itself a second time: one login
       * attempt could be redeemed once per second factor the holder had, leaving
       * two live refresh chains of which the browser keeps only the last.
       *
       * Optional, and it has to be: a challenge minted before this shipped
       * carries none, and refusing those would have signed everybody mid-login
       * out at deploy. They are unspendable-but-valid for their remaining five
       * minutes.
       */
      jti?: string;
      /**
       * #864 — which SESSION this token belongs to.
       *
       * The `RefreshToken` row's id. `authenticate` re-loaded the user on every
       * request, so "is this account still allowed in" was answered and "is this
       * SESSION still allowed in" could not be asked at all: revocation wrote
       * `revokedAt` on a row only `/auth/refresh` consulted, and the revoked
       * device kept full access for the rest of its access token's life.
       *
       * Optional, and it must be: every token in flight at deploy has none.
       * A token without it is honoured until it expires — at most one access
       * token's life — rather than signing the whole instance out at once. The
       * window closes by itself and cannot be re-opened, because nothing mints
       * a token without a `sid` any more.
       */
      sid?: string;
    };
    user: {
      userId: string;
      purpose?: TokenPurpose;
      ctx?: "admin" | "customer";
      challenge?: string;
      risk?: boolean;
      impersonatorId?: string;
      readOnly?: boolean;
      visitId?: string;
      jti?: string;
      sid?: string;
      /** The JWT's own issued-at, in seconds. Placed against the stop marker. */
      iat?: number;
    };
  }
}

/**
 * A stopped impersonation stops working (M34 T34.1b).
 *
 * The token is stateless, so "stop" cannot revoke a row — it records the moment
 * the operator's impersonations ended, and a token issued at or before it is
 * dead. Checked on EVERY authenticated request rather than at the routes that
 * seemed to matter, because the whole value of stopping is that it is complete.
 *
 * Costs one Redis read, and only for a request that carries an impersonation:
 * an ordinary session returns on the first line.
 */
/**
 * What a session signed in with an initial password may do: read its own
 * account and change the password (IDEA-71.1). Signing out needs no session.
 */
const INITIAL_PASSWORD_ROUTES: ReadonlySet<string> = new Set([
  "GET /admin/auth/me",
  "PATCH /admin/auth/me",
]);

function mayUseInitialPassword(request: FastifyRequest): boolean {
  return INITIAL_PASSWORD_ROUTES.has(`${request.method} ${request.routeOptions?.url ?? ""}`);
}

async function assertImpersonationStillLive(request: FastifyRequest): Promise<void> {
  const operatorId = request.user.impersonatorId;
  if (!operatorId) return;
  if (!(await isImpersonationLive(operatorId, request.user.iat))) {
    throw new UnauthorizedError({ messageKey: "auth.support_session_has_ended" });
  }
  // The operator must STILL hold the right (M34 T34.1d). Resolved from rows, so
  // revoking it ends every session they are running on the very next request
  // rather than at the next expiry — the M33 T33.1b rule applied to a session
  // rather than to a route. It also covers the second way a right can end:
  // since #150 a grant can lapse, and `resolveCapabilities` already refuses an
  // expired one, so a time-bounded impersonation right closes the same door.
  // `resolvePermissions`, so the operator's suffixed grants are visible here
  // too (#989) — a right held with a scope is still held.
  const held = await resolvePermissions(operatorId);
  // The permission this visit depends on is the one its OWN kind needs (M64
  // T64.1). Asking for `impersonation.create` here regardless of kind would
  // kill every read-only visit on its first request — the operator who holds
  // only `impersonation_readonly:manage` is exactly who the safe visit is for,
  // and they do not hold the writing permission by design.
  if (!permissionGranted(held, IMPERSONATION_PERMISSION_FOR[kindOf(request.user)])) {
    throw new UnauthorizedError({ messageKey: "auth.support_session_has_ended" });
  }
}

/** Which kind of visit this token is, from the token itself and nothing else. */
function kindOf(payload: { readOnly?: boolean }): ImpersonationKind {
  return payload.readOnly === true ? "readonly" : "write";
}

/**
 * One request, one credential (M80 T80.11).
 *
 * `@fastify/jwt` reads the `Authorization` header first and the cookie second,
 * so a request carrying both was authenticated by the header and the cookie
 * was ignored without a word. Two credentials that may name two accounts is
 * not a request to pick a winner for: a browser sends the cookie, a client
 * that keeps its own tokens sends the header, and one that sends both is told.
 */
function assertOneTransport(request: FastifyRequest): void {
  if (request.headers.authorization !== undefined && request.cookies.access_token !== undefined) {
    throw new BadRequestError({ messageKey: "auth.two_transports" });
  }
}

/**
 * Verify the access token, from the cookie or the bearer header.
 *
 * An expired token is told apart from a missing or malformed one
 * (`auth.access_expired`): the first is the ordinary moment to refresh, and a
 * client that cannot tell them apart either refreshes on every 401 or on none.
 */
async function verifyAccessToken(request: FastifyRequest): Promise<void> {
  assertOneTransport(request);
  try {
    await request.jwtVerify();
  } catch (error) {
    const expired = (error as { code?: string }).code === "FST_JWT_AUTHORIZATION_TOKEN_EXPIRED";
    throw expired
      ? new UnauthorizedError({ messageKey: "auth.access_expired" })
      : new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
  }
}

/**
 * Registers cookie + JWT support. Tokens always travel through HttpOnly
 * cookies, never in a JSON response body — per the architecture decision:
 * "JWT lives in a cookie, not localStorage".
 */
export interface AuthPluginOptions {
  /**
   * The app's composition (M72 T72.5): what the boot holds every declared guard
   * to. Without one, the guards are held to the core's capabilities alone.
   */
  composition?: Composition;
}

export default fp(async function authPlugin(fastify: FastifyInstance, options: AuthPluginOptions) {
  await fastify.register(fastifyCookie, {
    secret: fastify.config.COOKIE_SECRET,
  });

  await fastify.register(fastifyJwt, {
    secret: fastify.config.JWT_SECRET,
    cookie: {
      cookieName: "access_token",
      signed: false,
    },
  });

  fastify.decorate("authenticate", async function (request: FastifyRequest, _reply: FastifyReply) {
    // Thrown, not replied directly, so it goes through the same central
    // error handler (src/plugins/errorHandler.plugin.ts) as every other
    // AppError in the app — one consistent response shape everywhere.
    await verifyAccessToken(request);

    // A purpose-scoped token (the 2FA challenge) is not a session token.
    if (request.user.purpose) {
      throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
    }

    // A valid token proves the account existed when it was issued; re-load the
    // user so a deactivated or GDPR-deleted account loses access on its very
    // next request rather than whenever the ~15m access token happens to
    // expire — and so a scrubbed tombstone can never be served back as a
    // profile. Mirrors the check in authenticateAdmin.
    const user = await findUserById(request.user.userId);
    if (!user || user.deletedAt || user.status !== "ACTIVE") {
      throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
    }

    /**
     * 🔴 And is this SESSION still allowed in? (#864)
     *
     * The check above answers a question about the ACCOUNT. Revoking a session
     * writes `revokedAt` on a `RefreshToken` row, and until this nothing on the
     * authenticated path ever read it — so "revoke" meant "stop renewing" and
     * the device kept full access for the remaining life of its access token.
     *
     * The session directory exists for one situation: you believe a device is
     * not yours any more. Its promise is that pressing revoke ends it. What
     * happened instead, for fifteen minutes, was that the attacker kept reading
     * the account, could watch the directory to see what the owner had just
     * done, and could call `revoke-others` to end every legitimate session —
     * so the owner's response to a compromise handed the attacker the last word.
     * That last part is why this is not merely a shortened window: it turned a
     * containment action into a denial of service against the rightful owner.
     *
     * One indexed point read, on a path that already does `findUserById`.
     *
     * A token minted before this carries no `sid` and is honoured until it
     * expires. That is deliberate and it is bounded by one access token's life:
     * refusing them would sign out every person holding a live session at the
     * moment of deploy, and nothing mints a `sid`-less token any more, so the
     * gap closes on its own and cannot re-open.
     */
    if (request.user.sid && !(await sessionIsLive(request.user.sid))) {
      throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
    }

    // Stash the site language so locale negotiation needs no second query.
    request.userLocale = user.locale;
    // M34 T34.1a — the request resolves as the customer in every respect; this
    // records who is answerable for it. Read straight off the verified token,
    // so nothing downstream has to be told and nothing can forget to ask.
    request.impersonatorId = request.user.impersonatorId;
    request.impersonationReadOnly = request.user.readOnly === true;
    setRequestImpersonationVisit(request.user.visitId);
    // M64 T64.3 — a request inside a support visit opens a read buffer, and
    // one outside a visit does not. That `if` is what keeps the Prisma
    // extension a no-op for every ordinary request in the system.
    if (request.user.visitId) {
      beginVisitReads({
        visitId: request.user.visitId,
        // Whose ACCOUNT this visit is in — the token's `userId` is the subject
        // by construction, which is what an impersonation token means.
        subjectUserId: user.id,
        route: request.routeOptions?.url ?? request.url,
        total: 0,
        models: new Set(),
        personal: [],
      });
    }
    // The audit layer reads this rather than being handed it, so every module
    // that writes a row records the operator without knowing one exists.
    setRequestImpersonator(request.impersonatorId);
    // Who a change made in this request is attributed to (M37 T37.1b). An
    // impersonated session stays the CUSTOMER — the request resolves as them in
    // every other respect — and the kind is what records that an operator was
    // behind it, beside the `impersonatorId` that names which one.
    setRequestActor({
      id: user.id,
      kind: request.impersonatorId ? "IMPERSONATED" : "CUSTOMER",
    });
    await assertImpersonationStillLive(request);
  });

  // Guards the /admin surface. A valid token proves identity; this then
  // re-loads the user and confirms role === ADMIN and an active account,
  // straight from the DB — so a revoked/demoted/disabled admin loses access
  // on their very next request rather than whenever their JWT happens to
  // expire. The verified record is stashed on request.adminUser for handlers.
  fastify.decorate(
    "authenticateAdmin",
    async function (request: FastifyRequest, _reply: FastifyReply) {
      await verifyAccessToken(request);

      // A 2FA challenge token can never stand in for an admin session.
      if (request.user.purpose) {
        throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
      }

      // An impersonated session never reaches /admin (M34 T34.1b).
      //
      // The feature is "support sees what the customer sees", and the customer
      // surface is where that is true. A target ranked below the operator can
      // still be an administrator, so without this an operator could act inside
      // the panel as another admin — attributed, but with the action denylist
      // (T34.1c) not yet written and nobody having decided it should be
      // possible. Refused here rather than left for the denylist, because this
      // is the request at which it first becomes reachable.
      if (request.user.impersonatorId) {
        throw new ForbiddenError({ messageKey: "auth.support_session_cannot_use_the_admin_area" });
      }

      const user = await findUserById(request.user.userId);
      if (!user || user.deletedAt || user.status !== "ACTIVE" || user.role !== "ADMIN") {
        throw new ForbiddenError({ messageKey: "auth.administrator_access_required" });
      }

      /**
       * Is this SESSION still live? (#864)
       *
       * 🔴 The same three lines as in `authenticate` above, and they were missing
       * here for one commit: #864's scenarios are customer ones (`/me/sessions`,
       * `/auth/logout-all`), so every test it wrote passed while a revoked ADMIN
       * session kept full access to the panel. Found by #805's own test, which
       * revoked a session and then read `/admin/me` with it.
       *
       * 401 and not 403: the account may administer, and its session may not.
       * A 403 would tell a person whose session was ended that they are not an
       * administrator any more, which is both false and alarming.
       */
      if (request.user.sid && !(await sessionIsLive(request.user.sid))) {
        throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
      }

      // A password somebody else set signs in once, and that session may only
      // read who it is and change the password (IDEA-71.1, ASVS 5.0 6.4.1: an
      // initial secret must not become the long-term password). After the
      // session check, so a revoked session is still a 401.
      if (user.passwordChangeRequired && !mayUseInitialPassword(request)) {
        throw new PasswordChangeRequiredError({ messageKey: "auth.password_change_required" });
      }

      // Resolved ONCE per request, from the user's role rows, and stashed. Every
      // gate and every service below reads this same set, so a service can no
      // longer reach a different verdict than the gate that let the request in
      // — the second authority T33.1b had to ratchet is gone (T33.1e).
      const [globalCapabilities, assignments, memberships] = await Promise.all([
        resolveScopedCapabilities(user.id),
        prisma.roleAssignment.findMany({
          // An expired assignment is not a role they hold (#150), so it must not
          // appear in `roleKeys` either — a saved view shared with a role would
          // otherwise still be visible to a lapsed contractor.
          where: { userId: user.id, ...liveGrantFilter() },
          select: { roleId: true, role: { select: { key: true } } },
        }),
        // Read every request rather than cached with the capabilities, which is
        // what makes AC4 hold: suspending a membership or an organisation takes
        // effect on the very next request of a session established before it,
        // with no cache to remember to bust.
        resolveMemberships(user.id),
      ]);

      // After authentication, before authorisation (AC5): `requirePermission`
      // is a later onRequest hook, so the capability set it reads is already
      // the one this context grants.
      const organization = pickActingOrganization(
        requestedOrganizationKey(request.headers),
        memberships,
      );
      const scoped = await scopedCapabilitiesForContext(globalCapabilities, organization);
      const capabilities: CapabilitySet = new Set(
        scoped
          .map((raw) => parseScopedCapability(raw).capability)
          .filter((c) => isKnownCapability(c)),
      );

      request.adminUser = {
        id: user.id,
        capabilities,
        grants: scopedPermissionsFor(scoped),
        organization,
        memberships,
        roleIds: assignments.map((a) => a.roleId),
        roleKeys: assignments.map((a) => a.role.key),
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        preferredLocale: user.locale ?? null,
        // Admin panel language (M27 T27.10); null = follow preferredLocale/default.
        panelLocale: user.panelLocale ?? null,
      };
      // M37 T37.1b — the capture helper runs inside repositories that have no
      // request in scope, so the actor travels with the async execution rather
      // than through every signature between here and there.
      setRequestActor({ id: user.id, kind: "ADMIN" });
      // #1113 — so an audit row written anywhere in this request belongs to
      // the organisation the act was done in, not to the root by default.
      setRequestOrganization(organization.id);
      // #222 — so a person without a name is not called by part of an address
      // this operator may not see, whichever list names them.
      const mayOpen = opensAccounts(request.adminUser);
      setRequestReader({
        organizationId: organization.id,
        opensAccounts: mayOpen,
        // Only the words a tenant reads need a language; it is resolved once per request.
        ...(mayOpen ? {} : { locale: await resolveRequestLocale(request) }),
      });
    },
  );

  // Capability gate for a route group. Runs in `onRequest`, like the guards it
  // follows, so an admin without the capability is refused before the body is
  // validated — the same reasoning as BUG-AUTH-01 (#78). Assumes
  // `authenticateAdmin` already ran (so `request.adminUser` is set) — a
  // defensive 403 covers a mis-ordered hook.
  //
  // Since M33 T33.1b the answer comes from the user's ROLE ROWS rather than
  // from the enum on the request: `userHasCapability` unions the grants of every
  // role they hold, cached per user with an explicit bust on every write. The
  // hook was already async, so reading it is not a new await on the hot path.
  /**
   * Every permission a route declares, collected at registration so the boot
   * guard can check them all at once and name the endpoint that is wrong.
   */
  const declared: { endpoint: string; permission: string }[] = [];

  /** Where a guard records what it requires, for the `onRoute` hook to read. */
  const PERMISSION_TAG = "quarkinoPermission";
  const CAPABILITY_TAG = "quarkinoCapability";

  fastify.decorate("requirePermission", function (permission: string, endpoint?: string) {
    declared.push({ endpoint: endpoint ?? permission, permission });
    // Async so Fastify awaits it as a hook; the answer is already in hand,
    // expanded from the capability set `authenticateAdmin` resolved.
    // eslint-disable-next-line @typescript-eslint/require-await
    const guard = async function (request: FastifyRequest, _reply: FastifyReply): Promise<void> {
      const admin = request.adminUser;
      if (!admin) throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
      // The SCOPED grants the plugin already resolved, so this costs no query
      // and — the reason it changed in #989 — the gate and the scope resolvers
      // read one set. `permissionGranted` parses the suffix, so a role holding
      // only `users.view:own` passes a gate on `users.view`: the scope narrows
      // the ROWS, never the right.
      if (!permissionGranted(admin.grants, permission)) {
        throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
      }
    };
    // Tagged so the route can be ASKED what it requires (#538). The endpoint
    // inventory is a pure derivation of `app.swagger()`, which is the property
    // that lets `gen:inventory:check` fail on a stale committed copy — reading
    // the permission out of a closure would have needed a second source.
    return Object.assign(guard, { [PERMISSION_TAG]: permission });
  });

  /**
   * Copy each route's declared permission onto its OpenAPI operation (#538).
   *
   * The inventory is the QA matrix — what a person reads to decide what a
   * bundle must test — and a matrix that does not name the permission produces
   * a test that grants the wrong thing and passes for the wrong reason.
   *
   * A capability checked by name is published too, as `x-capability`, and every
   * `/admin` operation says by `x-authorization` which of the ways it decides
   * (#1465 A3): a client that shows a button has to know what to ask.
   */
  const refusals = new Map<string, (asker: Asker) => boolean>();
  const operations = new Set<string>();
  fastify.decorate("adminOperations", {
    refuses: (operation: string, asker: Asker) => refusals.get(operation)?.(asker) ?? false,
  });
  fastify.addHook("onRoute", function (routeOptions) {
    const refuses = refusesAsker([routeOptions.onRequest ?? []].flat());
    const path = routeOptions.url.replace(/:(\w+)/g, "{$1}").replace(/(.)\/$/, "$1");
    for (const method of [routeOptions.method].flat()) {
      operations.add(`${method} ${path}`);
      if (refuses) refusals.set(`${method} ${path}`, refuses);
    }
  });
  fastify.addHook("onRoute", function (routeOptions) {
    const tags = [routeOptions.onRequest ?? []]
      .flat()
      .map((hook) => hook as unknown as Record<string, unknown>);
    const tagged = (tag: string) =>
      tags.map((hook) => hook[tag]).find((value): value is string => typeof value === "string");
    const permission = tagged(PERMISSION_TAG);
    const capability = tagged(CAPABILITY_TAG);
    const authorization =
      permission !== undefined
        ? "permission"
        : capability !== undefined
          ? "capability"
          : routeAuthorizationOf(routeOptions.url);
    if (authorization === undefined) return;
    const schema = (routeOptions.schema ?? {}) as Record<string, unknown>;
    if (permission !== undefined) schema["x-permission"] = permission;
    if (capability !== undefined) schema["x-capability"] = capability;
    if (routeOptions.url.startsWith("/admin/")) schema["x-authorization"] = authorization;
    // From the guard that refuses, so the document cannot say otherwise (#368). A
    // route refused further in declares the mark in its schema (instance-guard.ts).
    const speaker = instanceSpeakerOf([routeOptions.onRequest ?? []].flat());
    if (speaker !== undefined) schema["x-instance-only"] = speaker;
    routeOptions.schema = schema;
  });

  /**
   * Boot guard: a route declaring a permission the catalog does not contain is
   * a route nobody can ever reach. Fail here, with an address, rather than at
   * the request that would have been silently refused.
   */
  fastify.addHook("onReady", function () {
    assertDeclaredPermissions(declared);
    // A menu item naming an operation nobody registered would never be read
    // only, and nothing would say why.
    const items = [
      ...(options.composition?.slot<NavGroupDefinition>("navGroups").entries ?? []).flatMap(
        (group) => group.items,
      ),
      ...(options.composition?.slot<NavItemPlacement>("navItems").entries ?? []).map(
        (placement) => placement.item,
      ),
    ];
    for (const { key, creates, changes } of items) {
      for (const operation of [creates ?? [], changes ?? []].flat()) {
        if (!operations.has(operation)) {
          throw new Error(`Nav item "${key}" names "${operation}", which is no operation here.`);
        }
      }
    }
    // And that somebody here could ever hold each (M72 T72.5 AC3): a guard
    // named after a capability only a disabled module declares is refused by
    // name, rather than refusing everybody at the request.
    assertGuardsReachable(
      declared,
      declaredCapabilities,
      options.composition
        ? options.composition.slot<CapabilityDeclaration>("capabilities").entries
        : composedCapabilities(),
    );
  });

  /**
   * The permission that lets a caller name somebody other than themselves in a
   * list filter (#560). One string, in one place, so the gate and the catalog
   * cannot drift.
   */
  const SUPERVISION_PERMISSION = "supervision.list";

  /**
   * Supervising is a power over colleagues, so it is gated separately from the
   * right to read the list at all (#560).
   *
   * The rule is deliberately narrow: a caller filtering by their OWN id needs
   * nothing extra, because "show me what I did" is not supervision. Naming
   * anybody else — or naming nobody but sending a value that is not the
   * caller's id — requires the capability.
   *
   * 🔒 What this gate does NOT do is decide what the caller may see. That stays
   * with the scope, applied in the query underneath. A supervisor holding an
   * `:own` grant on the resource passes this gate and still gets an empty page,
   * which is the correct answer: the filter narrows and never widens, and an
   * id outside the caller's scope must be indistinguishable from an id that
   * does not exist.
   */
  fastify.decorate(
    "requireSupervisionToNameAnother",
    function (
      endpoint: string,
      options?: { freeToNameOthers?: readonly ("createdBy" | "ownerId")[] },
    ) {
      // Registered with the boot guard like any declared permission, so a typo
      // here is a boot error with an address rather than a 403 nobody can explain.
      declared.push({ endpoint, permission: SUPERVISION_PERMISSION });
      // eslint-disable-next-line @typescript-eslint/require-await
      return async function (request: FastifyRequest, _reply: FastifyReply): Promise<void> {
        const admin = request.adminUser;
        if (!admin) throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
        const query = (request.query ?? {}) as Record<string, unknown>;
        const free = options?.freeToNameOthers ?? [];
        const named = [
          ...(free.includes("createdBy") ? [] : [query.createdBy]),
          ...(free.includes("ownerId") ? [] : [query.ownerId]),
        ].filter((value): value is string => typeof value === "string" && value !== "");
        if (named.length === 0) return;
        if (named.every((value) => value === admin.id)) return;
        if (!permissionGranted(admin.grants, SUPERVISION_PERMISSION)) {
          throw new ForbiddenError({ messageKey: "authz.supervision_required" });
        }
      };
    },
  );

  /** Every capability a guard checks directly, for the same boot check. */
  const declaredCapabilities: DeclaredCapability[] = [];

  fastify.decorate(
    "requireCapability",
    function (this: FastifyInstance, capability: AnyCapability, endpoint?: string) {
      declaredCapabilities.push({ endpoint: endpoint ?? `${this.prefix || "/"}/*`, capability });
      // Async so Fastify awaits it as a hook; the answer itself is already in
      // hand, resolved once by `authenticateAdmin`.
      // eslint-disable-next-line @typescript-eslint/require-await
      const guard = async function (request: FastifyRequest, _reply: FastifyReply): Promise<void> {
        const admin = request.adminUser;
        if (!admin || !admin.capabilities.has(capability)) {
          throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
        }
      };
      // Tagged for the same reason `requirePermission`'s guard is.
      return Object.assign(guard, { [CAPABILITY_TAG]: capability });
    },
  );

  // For endpoints that work for both guests and logged-in users (e.g. public
  // form submission). A valid token links the request to that user; a missing
  // or invalid token is not an error — the request just proceeds as a guest.
  fastify.decorate(
    "authenticateOptional",
    async function (request: FastifyRequest, _reply: FastifyReply) {
      // Before the `try`: two credentials on one request is the client's
      // mistake on any route, and a guest route is not where it is forgiven.
      assertOneTransport(request);
      // Only the token's verification is forgiven (F-015). The checks after it
      // used to sit inside the same `try`, so the refusal of an ended support
      // visit was caught and turned into a guest, after the request had already
      // been marked as that visit.
      try {
        await request.jwtVerify();
      } catch {
        request.authUserId = undefined;
        return;
      }
      // A 2FA challenge token doesn't identify a session — treat as a guest.
      if (request.user.purpose) {
        request.authUserId = undefined;
        return;
      }
      // Only link the request to a live, active account in a live session. A
      // deactivated or deleted user, or a session that was ended (F-015: the
      // required guard asks `sessionIsLive`, this one did not), is a guest
      // rather than acting as themselves (e.g. a form submission stays unlinked).
      const user = await findUserById(request.user.userId);
      const active = user && !user.deletedAt && user.status === "ACTIVE";
      const live = active && (!request.user.sid || (await sessionIsLive(request.user.sid)));
      if (!live) {
        request.authUserId = undefined;
        return;
      }
      // A stopped impersonation is not a guest — it is a refusal. Downgrading
      // it would let an ended session keep acting, quietly, on every route
      // that tolerates anonymity. Asked BEFORE the request is marked as the
      // person, and outside any catch.
      await assertImpersonationStillLive(request);

      request.authUserId = request.user.userId;
      request.userLocale = user.locale;
      request.impersonatorId = request.user.impersonatorId;
      request.impersonationReadOnly = request.user.readOnly === true;
      setRequestImpersonator(request.impersonatorId);
      setRequestImpersonationVisit(request.user.visitId);
      if (request.user.visitId) {
        beginVisitReads({
          visitId: request.user.visitId,
          subjectUserId: request.user.userId,
          route: request.routeOptions?.url ?? request.url,
          total: 0,
          models: new Set(),
          personal: [],
        });
      }
      setRequestActor({
        id: request.user.userId,
        kind: request.impersonatorId ? "IMPERSONATED" : "CUSTOMER",
      });
    },
  );
});
