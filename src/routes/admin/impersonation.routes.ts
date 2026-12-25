import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import {
  postStartImpersonation,
  postStartReadOnlyImpersonation,
} from "../../controllers/admin/admin-impersonation.controller.js";
import {
  startImpersonationResponseSchema,
  userIdParamsSchema,
} from "../../models/admin/impersonation.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";

/**
 * Starting a support session (M34 T34.1b).
 *
 * Two gates, and they refuse different things. `impersonation.create` answers
 * "may this operator ever do this"; the step-up wall answers "is this operator
 * at the keyboard right now". An unattended admin session with the permission is
 * exactly the case the second one exists for, and a policy-driven wall would
 * have let it through on any instance that had not opted into required 2FA — so
 * this route carries an UNCONDITIONAL one.
 *
 * There is no stop endpoint here. An impersonated session cannot reach /admin
 * at all, so the way out cannot live on it: see `POST /auth/impersonate/stop`.
 */
export default function adminImpersonationRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.post<{ Params: { id: string } }>(
    "/users/:id/impersonate",
    {
      onRequest: [
        fastify.requirePermission("impersonation.create", "POST /admin/users/:id/impersonate"),
        instanceOnly("impersonation.create", "user.instance_only"),
        buildFreshStepUpGuard(fastify),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "Start a support session as this user",
        operationId: "impersonateUser",
        description:
          "Replaces the caller's access cookie with a short-lived, non-renewable session that " +
          "acts as the named user while remaining attributed to the operator. Requires a FRESH " +
          "step-up whatever the instance's 2FA policy says. Refused against an account ranked at " +
          "or above the operator, and always refused against an install-tier account. A disabled " +
          "account is refused with 409 `impersonation.subject_disabled`. The " +
          "resulting session cannot reach /admin and cannot be refreshed; end it with " +
          "`POST /auth/impersonate/stop`.",
        security: [{ cookieAuth: [] }],
        params: userIdParamsSchema,
        response: {
          200: startImpersonationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postStartImpersonation,
  );

  /**
   * The same visit, with no write power at all (M64 T64.1, D64.2a).
   *
   * A second door rather than a flag, and the gate is the reason: capability
   * checks run `onRequest`, before a body is parsed, so a kind sent in a body
   * could not be gated the way every other permission in this codebase is. Two
   * routes make the kind a property of the GRANT the operator used — which is
   * D64.2, and which is why nothing inside the session can widen it.
   *
   * `impersonation.readonly.create`, which `impersonation:manage` also expands
   * to: an operator who may start the dangerous visit must not be refused the
   * safe one.
   */
  fastify.post<{ Params: { id: string } }>(
    "/users/:id/impersonate/readonly",
    {
      onRequest: [
        fastify.requirePermission(
          "impersonation.readonly.create",
          "POST /admin/users/:id/impersonate/readonly",
        ),
        instanceOnly("impersonation.readonly.create", "user.instance_only"),
        buildFreshStepUpGuard(fastify),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "Start a READ-ONLY support session as this user",
        operationId: "impersonateUserReadOnly",
        description:
          "The same session as `POST /admin/users/:id/impersonate`, except that every " +
          "mutating request it makes is refused at the plugin boundary — by METHOD, on every " +
          "route, with one exemption: `POST /auth/impersonate/stop`, which is the way out. " +
          "The kind is fixed when the visit starts and cannot be widened from inside it. " +
          "Requires `impersonation.readonly.create` and a FRESH step-up, exactly as the " +
          "writing visit does.",
        security: [{ cookieAuth: [] }],
        params: userIdParamsSchema,
        response: {
          200: startImpersonationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postStartReadOnlyImpersonation,
  );
}
