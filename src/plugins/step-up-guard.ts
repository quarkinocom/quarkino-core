import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { findUserById } from "../repositories/user/user.repository.js";
import { resolvePolicyFor, roleKeysOf } from "../services/security/two-factor-policy.js";
import { verifyStepUpToken } from "../services/security/step-up.service.js";
import { StepUpRequiredError } from "../utils/app-error.js";
import { STEP_UP_TOKEN_HEADER } from "../utils/session-transport.js";

const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

/**
 * The step-up proof this request presents: the cookie a browser holds, or the
 * `X-Step-Up-Token` header of a client that keeps its own tokens (M80 T80.11).
 * The header is read only when there is no cookie, so a browser's proof is
 * never one a page's script could have supplied.
 */
export function presentedStepUp(request: FastifyRequest): string | undefined {
  const cookie = request.cookies.step_up;
  if (cookie !== undefined) return cookie;
  const header = request.headers[STEP_UP_TOKEN_HEADER];
  return typeof header === "string" ? header : undefined;
}

/**
 * Policy-driven step-up guard for the admin write surface (M20 T20.11). Owner
 * decision: when the acting admin's 2FA policy is **required**, EVERY admin
 * mutation (POST/PATCH/PUT/DELETE) sits behind a recent-auth wall — a fresh
 * login or a `POST /me/security/step-up` within the window. When the policy is
 * `optional`/`off` the guard is a no-op (the owner's stated latitude), so the
 * existing flows are unchanged until an instance opts into `required`.
 *
 * Registered at the `/admin` plugin scope as a `preHandler`, so since #78 it
 * runs *after* each group's `onRequest` `authenticateAdmin` rather than before.
 * It still verifies the JWT itself and steps aside on any problem — those
 * branches are now belt-and-braces, since a request that reaches this hook has
 * already passed the guard, but they keep it correct wherever it is mounted.
 */
export function buildStepUpGuard(fastify: FastifyInstance) {
  return async function stepUpGuard(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    if (!MUTATING.has(request.method.toUpperCase())) {
      return; // reads never need step-up
    }
    const url = request.routeOptions?.url ?? request.url;
    // Login/logout/refresh are public or self-managed — never behind the wall.
    if (url.startsWith("/admin/auth/")) {
      return;
    }

    try {
      await request.jwtVerify();
    } catch {
      return; // no valid token — let authenticateAdmin 401 it
    }
    if (request.user.purpose) {
      return; // a challenge token — authenticateAdmin will reject it
    }

    const user = await findUserById(request.user.userId);
    if (!user || user.deletedAt || user.status !== "ACTIVE" || user.role !== "ADMIN") {
      return; // not a live admin — let authenticateAdmin handle it
    }

    const policy = await resolvePolicyFor({
      role: user.role,
      roleKeys: user.role === "ADMIN" ? await roleKeysOf(user.id) : [],
    });
    if (policy !== "required") {
      return;
    }

    if (!verifyStepUpToken(fastify, presentedStepUp(request), user.id)) {
      throw new StepUpRequiredError();
    }
  };
}

/**
 * An UNCONDITIONAL step-up wall for one route (M34 T34.1b).
 *
 * `buildStepUpGuard` above is policy-driven on purpose: it applies only where
 * the acting admin's 2FA policy is `required`, which is the owner's stated
 * latitude for the admin surface at large. Impersonation is not part of that
 * latitude. Signing in as somebody else is the one action whose whole risk is
 * that an unattended session could start it, so it asks for recent proof of
 * identity on every instance, whatever the policy says.
 *
 * Throws `StepUpRequiredError`, so the client gets the step-up challenge and
 * knows what to do — a plain 403 would say "you may not", which is false.
 */
export function buildFreshStepUpGuard(fastify: FastifyInstance) {
  return async function requireFreshStepUp(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    // Runs after `authenticateAdmin`, so the identity is already established.
    const userId = request.adminUser?.id ?? request.user?.userId;
    if (!userId) return; // not authenticated — the auth guard answers first
    if (!verifyStepUpToken(fastify, presentedStepUp(request), userId)) {
      throw new StepUpRequiredError();
    }
    return Promise.resolve();
  };
}
