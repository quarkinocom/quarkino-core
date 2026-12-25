import type { FastifyInstance } from "fastify";
import { instanceOnly, instanceWrite } from "../../plugins/instance-guard.js";
import {
  createRoleForAdmin,
  deleteRoleForAdmin,
  getRoleForAdmin,
  getUserRoles,
  listRolesForAdmin,
  setRoleCapabilities,
  setRoleAssignmentExpiry,
  setUserRoles,
  updateRoleForAdmin,
  type RoleBody,
} from "../../services/authz/role-admin.service.js";
import {
  capabilityCatalogueResponseSchema,
  createRoleBodySchema,
  deleteRoleQuerySchema,
  roleIdParamsSchema,
  roleListQuerySchema,
  roleListResponseSchema,
  roleResponseSchema,
  setCapabilitiesBodySchema,
  setAssignmentExpiryBodySchema,
  setUserRolesBodySchema,
  userRoleParamsSchema,
  updateRoleBodySchema,
  userIdParamsSchema,
  userRolesResponseSchema,
} from "../../models/admin/role.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { getGrantableCapabilities } from "../../controllers/admin/admin-permissions.controller.js";
import type { PageRequest } from "../../utils/pagination.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";

/**
 * Roles, grants and assignment (M33 T33.1c).
 *
 * Gated on `users:manage` for now: assigning a role is the same act as setting
 * someone's `adminRole` was, and that lives behind `users:manage` today. It
 * becomes a first-class `roles.*` permission in T33.2c, once permissions exist.
 *
 * The escalation guards belong to T33.1d — until they land, this surface trusts
 * `users:manage` completely, which is exactly what T33.1d exists to stop.
 */
export default function adminRoleRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const tag = "admin-roles";
  const sec = [{ cookieAuth: [] }];
  const errors = { 401: errorRef, 403: errorRef, 404: errorRef, 409: errorRef, 422: errorRef };
  // The surface that decides who may decide. `roles.permit` is the right to
  // grant rights — the verb the vocabulary added for exactly this (T33.2a).
  const list = fastify.requirePermission("roles.list", "GET /admin/roles");
  const view = fastify.requirePermission("roles.view", "GET /admin/roles/:id");
  const create = instanceWrite(fastify, "roles.create", "POST /admin/roles");
  const edit = instanceWrite(fastify, "roles.edit", "PATCH /admin/roles/:id");
  const destroy = instanceWrite(fastify, "roles.destroy", "DELETE /admin/roles/:id");
  const mayAssign = fastify.requirePermission("roles.permit", "PUT /admin/users/:id/roles");
  const permit = instanceWrite(fastify, "roles.permit", "PUT /admin/roles/:id/capabilities");
  const catalogue = fastify.requirePermission("roles.view", "GET /admin/roles/capabilities");

  fastify.get<{ Querystring: PageRequest }>(
    "/roles",
    {
      onRequest: list,
      config: { listCounts: { system: { isSystem: true }, custom: { isSystem: false } } },
      schema: {
        tags: [tag],
        summary: "List roles (paginated)",
        operationId: "listRoles",
        security: sec,
        querystring: roleListQuerySchema,
        response: { 200: roleListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => reply.code(200).send(await listRolesForAdmin(request.query)),
  );

  fastify.get(
    "/roles/capabilities",
    {
      onRequest: catalogue,
      schema: {
        tags: [tag],
        summary: "What a role may be granted on this instance",
        operationId: "listGrantableCapabilities",
        description:
          "The role editor's catalogue: the capabilities of the kernel and of every enabled " +
          "module, sorted by key, each with the unit that declares it and the system roles that " +
          "hold it by default. A module that is not enabled lists none of its own; a role that " +
          "already holds one keeps it, unlisted. Never paginated: a catalogue is not a list.",
        security: sec,
        response: { 200: capabilityCatalogueResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getGrantableCapabilities,
  );

  fastify.get<{ Params: { id: string } }>(
    "/roles/:id",
    {
      onRequest: view,
      schema: {
        tags: [tag],
        summary: "One role, with its grants and how many people hold it",
        operationId: "getRole",
        security: sec,
        params: roleIdParamsSchema,
        response: { 200: roleResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => reply.code(200).send(await getRoleForAdmin(request.params.id)),
  );

  fastify.post<{ Body: RoleBody }>(
    "/roles",
    {
      onRequest: create,
      schema: {
        tags: [tag],
        summary: "Create a role",
        operationId: "createRole",
        security: sec,
        body: createRoleBodySchema(),
        response: { 201: roleResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const result = await createRoleForAdmin(request.body, request.adminUser!.id);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.RoleCreate,
          targetType: AuditTargetType.Role,
          targetId: result.role.id,
          metadata: { key: result.role.key, capabilities: result.role.capabilities },
        },
        request.log,
      );
      return reply.code(201).send(result);
    },
  );

  fastify.patch<{ Params: { id: string }; Body: RoleBody }>(
    "/roles/:id",
    {
      onRequest: edit,
      schema: {
        tags: [tag],
        summary: "Edit a role's name, description, level or order",
        operationId: "updateRole",
        description:
          "`key` is deliberately not editable: it is the address code and seeds use to find a " +
          "role, so re-keying one would silently detach every reference to it.",
        security: sec,
        params: roleIdParamsSchema,
        body: updateRoleBodySchema,
        response: { 200: roleResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const result = await updateRoleForAdmin(
        request.params.id,
        request.body,
        request.adminUser!.id,
      );
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.RoleUpdate,
          targetType: AuditTargetType.Role,
          targetId: request.params.id,
          metadata: { fields: Object.keys(request.body).filter((field) => field !== "version") },
        },
        request.log,
      );
      return reply.code(200).send(result);
    },
  );

  fastify.put<{ Params: { id: string }; Body: { capabilities: string[]; version?: string } }>(
    "/roles/:id/capabilities",
    {
      onRequest: permit,
      schema: {
        tags: [tag],
        summary: "Replace a role's grants",
        operationId: "setRoleCapabilities",
        description:
          "A PUT: the body is the new grant set in full. Every holder's next request is " +
          "evaluated against it — the capability cache is busted, never waited out.",
        security: sec,
        params: roleIdParamsSchema,
        body: setCapabilitiesBodySchema(),
        response: { 200: roleResponseSchema, 400: errorRef, ...errors, 503: errorRef },
      },
    },
    async (request, reply) => {
      const result = await setRoleCapabilities(
        request.params.id,
        request.body.capabilities,
        request.adminUser!.id,
        request.body.version,
      );
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.RoleCapabilitiesChange,
          targetType: AuditTargetType.Role,
          targetId: request.params.id,
          // The diff, not just the fact (IDEA-33.5 / #152). "Role edited" does
          // not answer an audit; "gained orders:manage, lost content:manage"
          // does — and adding it later would mean migrating written rows.
          metadata: {
            before: result.before,
            after: result.after,
            granted: result.after.filter((c) => !result.before.includes(c)),
            revoked: result.before.filter((c) => !result.after.includes(c)),
          },
        },
        request.log,
      );
      return reply.code(200).send(result);
    },
  );

  fastify.delete<{ Params: { id: string }; Querystring: { reassignTo?: string } }>(
    "/roles/:id",
    {
      onRequest: destroy,
      schema: {
        tags: [tag],
        summary: "Delete a role",
        operationId: "deleteRole",
        description:
          "Refused while anyone holds it — cascading the assignments away would silently remove " +
          "people's access. Pass `?reassignTo=<roleId>` to say where the holders go instead.",
        security: sec,
        params: roleIdParamsSchema,
        querystring: deleteRoleQuerySchema,
        response: { 204: { type: "null" }, 400: errorRef, ...errors, 503: errorRef },
      },
    },
    async (request, reply) => {
      await deleteRoleForAdmin(request.params.id, request.query.reassignTo, request.adminUser!.id);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.RoleDelete,
          targetType: AuditTargetType.Role,
          targetId: request.params.id,
          metadata: { reassignTo: request.query.reassignTo ?? null },
        },
        request.log,
      );
      return reply.code(204).send();
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/users/:id/roles",
    {
      onRequest: [view, instanceOnly("roles.view", "user.instance_only")],
      schema: {
        tags: [tag],
        summary: "The roles a user holds, and the capabilities they resolve to",
        operationId: "listUserRoles",
        security: sec,
        params: userIdParamsSchema,
        response: { 200: userRolesResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => reply.code(200).send(await getUserRoles(request.params.id)),
  );

  fastify.put<{ Params: { id: string }; Body: { roleIds: string[] } }>(
    "/users/:id/roles",
    {
      onRequest: [mayAssign, instanceOnly("roles.permit", "user.instance_only")],
      schema: {
        tags: [tag],
        summary: "Replace the roles a user holds",
        operationId: "replaceUserRoles",
        description:
          "A PUT: the body is the full set. The response carries the resolved capabilities so a " +
          "caller can see the effect without a second request.",
        security: sec,
        params: userIdParamsSchema,
        body: setUserRolesBodySchema,
        response: { 200: userRolesResponseSchema, 400: errorRef, ...errors, 503: errorRef },
      },
    },
    async (request, reply) => {
      const result = await setUserRoles(
        request.params.id,
        request.body.roleIds,
        request.adminUser!.id,
      );
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.UserRolesChange,
          targetType: AuditTargetType.User,
          targetId: request.params.id,
          metadata: { roleIds: request.body.roleIds },
        },
        request.log,
      );
      return reply.code(200).send(result);
    },
  );

  fastify.patch<{ Params: { id: string; roleId: string }; Body: { expiresAt: string | null } }>(
    "/users/:id/roles/:roleId",
    {
      onRequest: [mayAssign, instanceOnly("roles.permit", "user.instance_only")],
      schema: {
        tags: [tag],
        summary: "Bound one of a user's grants with an end date, or remove the end date",
        operationId: "updateUserRoleGrant",
        description:
          "For contractors and temporary cover. The expiry is enforced at READ time, so the " +
          "grant stops applying at the instant it expires whether or not the sweep that removes " +
          "the row has run. Refused when it would leave nobody permanently able to administer " +
          "the instance — an end date on the last such grant is a scheduled lock-out.",
        security: sec,
        params: userRoleParamsSchema,
        body: setAssignmentExpiryBodySchema,
        response: { 200: userRolesResponseSchema, 400: errorRef, ...errors, 503: errorRef },
      },
    },
    async (request, reply) => {
      const { id, roleId } = request.params;
      const expiresAt = request.body.expiresAt === null ? null : new Date(request.body.expiresAt);
      const result = await setRoleAssignmentExpiry(id, roleId, expiresAt, request.adminUser!.id);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.UserRoleGrantExpiry,
          targetType: AuditTargetType.User,
          targetId: id,
          metadata: { roleId, expiresAt: request.body.expiresAt },
        },
        request.log,
      );
      return reply.code(200).send(result);
    },
  );
}
