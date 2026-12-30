import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import {
  deleteUserSecondFactor,
  deleteUserSession,
  getUserActivity,
  getUserSessions,
  postRevokeAllUserSessions,
} from "../../controllers/admin/admin-impersonation.controller.js";
import { userIdParamsSchema } from "../../models/admin/impersonation.schemas.js";
import {
  adminActivityResponseSchema,
  adminRemoveSecondFactorResponseSchema,
  adminRevokeSessionResponseSchema,
  adminSessionsResponseSchema,
} from "../../models/security/security.schemas.js";
import { listQuerySchema } from "../../models/list.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * Where an account is signed in, read by an operator (M34 T34.2a).
 *
 * Its own file rather than sitting beside the impersonation endpoints, even
 * though the two were written together. A route file is owned by ONE lane, and
 * these belong to different ones: support sessions are an auth-surface subject
 * (T30.69, lane L3) and the user directory is a back-office one. Sharing a file
 * would mean two lanes could not run concurrently, which is a real cost for a
 * cosmetic saving.
 */
export default function adminUserSessionRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Params: { id: string }; Querystring: ListQueryInput }>(
    "/users/:id/sessions",
    {
      onRequest: [
        fastify.requirePermission("users.view", "GET /admin/users/:id/sessions"),
        instanceOnly("users.view", "user.instance_only"),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "Where this account is signed in",
        operationId: "listUserSessions",
        description:
          "The same directory the customer sees at `/me/security/sessions`, read by an operator " +
          "— including any LIVE support visit, so an operator can see that a colleague is already " +
          "in the account. Never returns token material. The read itself is audited: knowing " +
          "where somebody is signed in is the kind of look that should leave a trace.",
        security: [{ cookieAuth: [] }],
        params: userIdParamsSchema,
        querystring: listQuerySchema,
        response: {
          200: adminSessionsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getUserSessions,
  );

  fastify.delete<{ Params: { id: string; sessionId: string } }>(
    "/users/:id/sessions/:sessionId",
    {
      onRequest: [
        fastify.requirePermission("users.edit", "DELETE /admin/users/:id/sessions/:id"),
        instanceOnly("users.edit", "user.instance_only"),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "End one of this account's sessions",
        operationId: "revokeUserSession",
        description:
          "Revokes the whole rotation CHAIN, not just the row named — a session the customer's " +
          "browser rotated between the listing and the click would otherwise survive with nobody " +
          "able to see it. The customer is notified: being signed out by somebody else looks " +
          "exactly like a compromise from the inside. A session id that is not this account's " +
          "404s rather than 403s, so the endpoint is not an existence oracle. An account that " +
          "holds a role is refused (403 `role.cannot_act_on_role_at_or_above_your_level`) " +
          "unless the caller outranks every role it holds, or the account is the caller's own.",
        security: [{ cookieAuth: [] }],
        params: sessionParamsSchema,
        response: {
          200: adminRevokeSessionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteUserSession,
  );

  fastify.post<{ Params: { id: string } }>(
    "/users/:id/sessions/revoke-all",
    {
      onRequest: [
        fastify.requirePermission("users.edit", "POST /admin/users/:id/sessions/revoke-all"),
        instanceOnly("users.edit", "user.instance_only"),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "End every session this account has",
        operationId: "revokeAllUserSessions",
        description:
          "Not 'revoke others': the operator holds none of the customer's sessions to keep, and " +
          "pretending otherwise would leave one alive with nobody able to say which. An account " +
          "that holds a role is refused (403 `role.cannot_act_on_role_at_or_above_your_level`) " +
          "unless the caller outranks every role it holds, or the account is the caller's own.",
        security: [{ cookieAuth: [] }],
        params: userIdParamsSchema,
        response: {
          200: adminRevokeSessionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postRevokeAllUserSessions,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/users/:id/second-factor",
    {
      onRequest: [
        fastify.requirePermission(
          "users.second_factor.destroy",
          "DELETE /admin/users/:id/second-factor",
        ),
        buildFreshStepUpGuard(fastify),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "Remove this account's lost second sign-in step",
        operationId: "removeUserSecondFactor",
        "x-instance-only": "all_orgs",
        description:
          "Takes away the authenticator, every passkey and every recovery code in one step, for a " +
          "person who lost them and cannot use the owner's own route. Needs " +
          "`second_factor_reset:manage` (held by the super-admin and the developer, and by " +
          "nobody else unless an instance grants it) and a FRESH step-up. The person is told by " +
          "email and the act is audited with what was there, by count. 403 " +
          "`security.second_factor_not_your_own` for the caller's own account, 403 " +
          "`security.second_factor_is_the_instances` for an operator acting for one organisation, and 403 " +
          "`role.cannot_act_on_role_at_or_above_your_level` for an account that holds a role the " +
          "caller does not outrank. An account with no second step answers 200 `changed: false` " +
          "and nothing is written.",
        security: [{ cookieAuth: [] }],
        params: userIdParamsSchema,
        response: {
          200: adminRemoveSecondFactorResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteUserSecondFactor,
  );

  fastify.get<{ Params: { id: string }; Querystring: ListQueryInput }>(
    "/users/:id/activity",
    {
      onRequest: [
        fastify.requirePermission("users.view", "GET /admin/users/:id/activity"),
        instanceOnly("users.view", "user.instance_only"),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "What happened to this account: sign-ins, failures and security changes",
        operationId: "listUserActivity",
        description:
          "The same feed the customer sees at `/me/security/activity` — one composition, not a " +
          "second query, so an operator on a support call is looking at exactly what the person " +
          "is describing. Carries no email address. The read is audited.",
        security: [{ cookieAuth: [] }],
        params: userIdParamsSchema,
        querystring: listQuerySchema,
        response: {
          200: adminActivityResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getUserActivity,
  );
}

const sessionParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "sessionId"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    sessionId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;
