import { namePlaces } from "../../plugins/place-names.js";
import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import type { UserRole, UserStatus } from "../../generated/prisma/enums.js";
import {
  activateUser,
  deactivateUser,
  deleteUser,
  deleteUserAddress,
  getUserAddresses,
  getUserById,
  getUsers,
  getUsersExport,
  patchUser,
  patchUserEmail,
  patchUserRole,
  postUser,
  postUserPhoneOverride,
} from "../../controllers/user/admin-user.controller.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";
import {
  addressListResponseSchema,
  adminUserListResponseSchema,
  adminUserPageResponseSchema,
  adminUserResponseSchema,
  adminUserRoleResponseSchema,
  changeEmailBodySchema,
  changeRoleBodySchema,
  createUserBodySchema,
  exportUsersQuerySchema,
  idParamsSchema,
  listUsersQuerySchema,
  overridePhoneBodySchema,
  userAddressParamsSchema,
} from "../../models/user/admin-user.schemas.js";
import { updateProfileBodySchema } from "../../models/account/profile.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import type { UpdateProfileBody } from "../../models/account/profile.types.js";
import { addressListQuerySchema } from "../../models/account/address.schemas.js";
import type {
  ChangeUserEmailBody,
  ChangeUserRoleBody,
  CreateUserBody,
} from "../../services/user/admin-user.service.js";

/**
 * Admin user management. Every route is admin-guarded. Read endpoints here;
 * mutations (edit/activate/deactivate/delete + addresses) are added in T4.3–T4.6.
 */
export default function adminUserRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  fastify.addHook("preSerialization", namePlaces);
  const can_list = [
    fastify.requirePermission("users.list", "users.list"),
    instanceOnly("users.list", "user.instance_only"),
  ];
  const can_export = [
    fastify.requirePermission("users.export", "users.export"),
    instanceOnly("users.export", "user.instance_only"),
  ];
  const can_create = [
    fastify.requirePermission("users.create", "users.create"),
    instanceOnly("users.create", "user.instance_only"),
  ];
  const can_view = [
    fastify.requirePermission("users.view", "users.view"),
    instanceOnly("users.view", "user.instance_only"),
  ];
  const can_destroy = [
    fastify.requirePermission("users.destroy", "users.destroy"),
    instanceOnly("users.destroy", "user.instance_only"),
  ];
  const can_edit = [
    fastify.requirePermission("users.edit", "users.edit"),
    instanceOnly("users.edit", "user.instance_only"),
  ];
  const can_block = [
    fastify.requirePermission("users.block", "users.block"),
    instanceOnly("users.block", "user.instance_only"),
  ];

  fastify.get<{
    Querystring: {
      q?: string;
      role?: UserRole;
      status?: UserStatus;
      page?: number;
      pageSize?: number;
    };
  }>(
    "/",
    {
      onRequest: can_list,
      config: {
        listCounts: {
          customers: { role: "CUSTOMER" },
          operators: { role: "ADMIN" },
          disabled: { status: "DISABLED" },
        },
      },
      schema: {
        tags: ["admin-users"],
        summary: "List users (paginated; search by email/name/phone; filter by role/status)",
        operationId: "listUsers",
        security: [{ cookieAuth: [] }],
        querystring: listUsersQuerySchema,
        response: { 200: adminUserListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getUsers,
  );

  fastify.get<{
    Querystring: { q?: string; role?: UserRole; status?: UserStatus } & Record<string, unknown>;
  }>(
    "/export",
    {
      onRequest: can_export,
      schema: {
        tags: ["admin-users"],
        summary: "Export the filtered user set as CSV",
        operationId: "exportUsers",
        description:
          "Returns a text/csv attachment of every user matching the same filters as the list " +
          "(`q`, `role`, `status`, `label` and the date ranges): the whole set, not a page, so " +
          "`page`, `pageSize` and `sort` are accepted and ignored. Columns are a safe whitelist — " +
          "no password or token material.",
        security: [{ cookieAuth: [] }],
        querystring: exportUsersQuerySchema,
        response: {
          // Per-response content, not an operation-level `produces`: the latter
          // applied text/csv to the ERROR responses too, so the document claimed
          // a 401 body was a CSV (#532).
          200: {
            description: "The CSV attachment.",
            content: { "text/csv": { schema: { type: "string" } } },
          },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          503: errorRef,
        },
      },
    },
    getUsersExport,
  );

  fastify.post<{ Body: CreateUserBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-users"],
        summary: "Create a new customer account (sends a welcome + optional verification email)",
        operationId: "createUser",
        description:
          "Creates a CUSTOMER. Always emails a welcome message. If `emailVerified` is not set, the " +
          "email is left unverified and a verification link is sent to the address. A duplicate " +
          "email or phone → 409. Admins are created via role management, not here.",
        security: [{ cookieAuth: [] }],
        body: createUserBodySchema,
        response: {
          201: adminUserResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postUser,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-users"],
        summary: "Get a user's full detail (profile + address book + activity counts)",
        operationId: "getUser",
        security: [{ cookieAuth: [] }],
        description:
          "An account absorbed by a merge answers 410 `user.merged` with `error.details.mergedIntoId`, " +
          "the account it became part of; an unknown or erased id is 404.",
        params: idParamsSchema,
        response: {
          200: withLabelsOnDetail(adminUserPageResponseSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
          410: errorRef,
        },
      },
    },
    getUserById,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-users"],
        summary: "Delete a user (GDPR erasure: soft-delete + PII scrub + session removal)",
        operationId: "deleteUser",
        description:
          "Soft-deletes the user and scrubs all PII (email tombstoned, name/phone/metadata cleared), " +
          "revokes sessions, removes identity records, and detaches retained business records. " +
          "Blocks deleting your own account or the last active admin. An account that holds a " +
          "role is refused (403 `role.cannot_act_on_role_at_or_above_your_level`) unless the " +
          "caller outranks every role it holds, and nothing of it is removed.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: {
          204: { type: "null" },
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          503: errorRef,
        },
      },
    },
    deleteUser,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateProfileBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-users"],
        summary: "Edit a user's profile (name/phone/locale/consent; email is immutable)",
        operationId: "updateUser",
        description:
          "Updates editable profile fields. `email` and any unknown field are rejected (400). " +
          "A phone already used by another account → 409. Changing the phone of an account " +
          "that holds a role is refused (403 `role.cannot_act_on_role_at_or_above_your_level`) " +
          "unless the caller outranks every role it holds, or the account is the caller's own; " +
          "the other fields compare no rank. A NEW phone is not written (#252): it is held " +
          "pending (`pendingPhone` on the answer) until the person enters the code sent to it " +
          "(`POST /me/profile/phone/confirm`), and only then becomes the account's number, " +
          "verified. The person is told at once at the email and at the old number " +
          "(`account.phone_change_started_by_support`), and the audit row `user.phone_change` " +
          "carries `{ from, to, pending: true }`. 422 `account.phone_invalid` or " +
          "`account.phone_verification_unavailable` (no gateway reaches the number) refuses the " +
          "whole edit. A phone REMOVED (`null`) is written at once and told " +
          "(`account.phone_changed_by_support`). One account's number moves at most six times " +
          "an hour (429). A person who lost their phone and cannot sign in is " +
          "`POST /admin/users/{id}/phone-override`.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: updateProfileBodySchema,
        response: {
          200: adminUserResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    patchUser,
  );

  fastify.post<{ Params: { id: string }; Body: { phone: string; reason: string } }>(
    "/:id/phone-override",
    {
      onRequest: [
        fastify.requirePermission(
          "users.phone_override.create",
          "POST /admin/users/:id/phone-override",
        ),
        buildFreshStepUpGuard(fastify),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "Put a new phone number in force for a person who lost theirs",
        operationId: "overrideUserPhone",
        "x-instance-only": "all_orgs",
        description:
          "For a person who lost their phone and cannot sign in to enter the code a change " +
          "waits for (#252). Writes the number at once, unproved: `phoneVerifiedAt` is cleared " +
          "and set again the first time a code sent to the number signs the person in, so it " +
          "counts for no step-up until then. Drops any pending change, and ENDS every session " +
          "and trusted device on the account: the lost phone may be signed in. Needs " +
          "`phone_override:manage` (held by the super-admin and the developer, and by nobody " +
          "else unless an instance grants it), a FRESH step-up and a `reason`, kept in the " +
          "audit row `user.phone_override` `{ from, to, reason, sessionsEnded, devicesForgotten }`; " +
          "the person's activity feed lists the change and who made it, without the reason. The " +
          "person is told (`account.phone_put_in_force_by_support`) at their email and, by text, " +
          "at the number the account lost. 403 " +
          "`account.phone_override_not_your_own` for the caller's own account, 403 " +
          "`account.phone_override_is_the_instances` for an operator acting for one " +
          "organisation, 403 `role.cannot_act_on_role_at_or_above_your_level` for an account " +
          "that holds a role the caller does not outrank; 409 `account.phone_in_use`; 422 " +
          "`account.phone_invalid` or `account.phone_unchanged`; 429 with support's change, at " +
          "most six an hour.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: overridePhoneBodySchema,
        response: {
          200: adminUserResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    postUserPhoneOverride,
  );

  fastify.patch<{ Params: { id: string }; Body: ChangeUserEmailBody }>(
    "/:id/email",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-users"],
        summary: "Change a user's email (with re-verification)",
        operationId: "changeUserEmail",
        description:
          "Sets a new email after a uniqueness check (409 on conflict). If `markVerified` is true " +
          "the email is marked verified immediately; otherwise it is left unverified and a " +
          "verification link is emailed to the new address. Existing sessions stay valid. An " +
          "account that holds a role is refused (403 " +
          "`role.cannot_act_on_role_at_or_above_your_level`) unless the caller outranks every " +
          "role it holds, or the account is the caller's own: nobody is told and nothing moves.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: changeEmailBodySchema,
        response: {
          200: adminUserResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchUserEmail,
  );

  fastify.patch<{ Params: { id: string }; Body: ChangeUserRoleBody }>(
    "/:id/role",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-users"],
        summary: "Promote or demote a user (ADMIN ↔ CUSTOMER)",
        operationId: "changeUserRole",
        description:
          "Promoting to ADMIN requires a `password` (admins log in with a password) → 400 without " +
          "one. Demoting is blocked for your own account or the last active admin (409), and for " +
          "anybody holding a role you do not outrank (403) — the same rule " +
          "`PUT /admin/users/{id}/roles` applies when a grant is removed. Unknown id → 404. The " +
          "response never includes password material.\n\n" +
          "`roleKeys` is what the account holds AFTER the change: demotion does NOT drop the role " +
          "grants, so a re-promotion restores every capability the account had rather than creating " +
          "a blank administrator.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: changeRoleBodySchema,
        response: {
          200: adminUserRoleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    patchUserRole,
  );

  // `PATCH /:id/admin-role` is gone (#537). A person's access is the set of
  // ROLES they hold, so it is assigned through `PUT /admin/users/:id/roles`
  // (M33 T33.1c) — which also carries the escalation guards this endpoint never
  // had, and can express holding more than one role.

  fastify.post<{ Params: { id: string } }>(
    "/:id/deactivate",
    {
      onRequest: can_block,
      schema: {
        tags: ["admin-users"],
        summary: "Deactivate a user (DISABLED + revoke all their sessions)",
        operationId: "deactivateUser",
        description:
          "Blocks deactivating your own account or the last active admin. A DISABLED user can no " +
          "longer authenticate and their refresh tokens are revoked. An account that holds a " +
          "role is refused (403 `role.cannot_act_on_role_at_or_above_your_level`) unless the " +
          "caller outranks every role it holds; an account holding none is anybody's who has " +
          "`users.block`.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: {
          200: adminUserResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          503: errorRef,
        },
      },
    },
    deactivateUser,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/activate",
    {
      // M81 T81.20: what one permission closes, the same permission opens.
      // `users.block` is asked AS WELL AS `users.edit` for one release (the
      // upgrade note says so), so that nobody who could reopen an account
      // yesterday finds a new door today without having been told; whether
      // `users.edit` then goes is the owner's (Q81.5). `users.edit` stays
      // first because the first guard is the one the operation publishes as
      // `x-permission`, and that is what this release still asks of everybody.
      onRequest: [...can_edit, ...can_block],
      schema: {
        tags: ["admin-users"],
        summary: "Reactivate a user (status → ACTIVE)",
        operationId: "activateUser",
        description:
          "Requires `users.block` as well as `users.edit`. An account that holds a role is " +
          "refused (403 `role.cannot_act_on_role_at_or_above_your_level`) unless the caller " +
          "outranks every role it holds. Idempotent for an account that is already ACTIVE; " +
          "the sessions a deactivation ended stay ended.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: { 200: adminUserResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    activateUser,
  );

  fastify.get<{ Params: { id: string }; Querystring: PageRequest }>(
    "/:id/addresses",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-users"],
        summary: "List a user's saved addresses",
        operationId: "listUserAddresses",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        querystring: addressListQuerySchema,
        response: {
          200: addressListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getUserAddresses,
  );

  fastify.delete<{ Params: { id: string; addressId: string } }>(
    "/:id/addresses/:addressId",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-users"],
        summary: "Delete one of a user's addresses (default is re-promoted)",
        operationId: "deleteUserAddress",
        security: [{ cookieAuth: [] }],
        params: userAddressParamsSchema,
        response: {
          204: { type: "null" },
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteUserAddress,
  );
}
