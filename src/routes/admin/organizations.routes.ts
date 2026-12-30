import { platformOnly } from "../../plugins/instance-guard.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  HookHandlerDoneFunction,
} from "fastify";
import {
  createOrganization,
  deleteOrganization,
  getOrganization,
  listOrganizations,
  updateOrganization,
  type OrganizationBody,
} from "../../services/organization/organization-admin.service.js";
import {
  listMembers,
  removeMember,
  updateMember,
} from "../../services/organization/membership-admin.service.js";
import {
  inviteToOrganization,
  listInvitations,
  revokeInvitation,
} from "../../services/organization/invitation.service.js";
import {
  assertMayAdministerOrganization,
  assertPlatformAdmin,
} from "../../services/organization/organization-access.js";
import { getAssignableRoles } from "../../controllers/admin/organization-role.controller.js";
import {
  deleteStorefrontKey,
  getStorefrontKeys,
  postStorefrontKey,
} from "../../controllers/admin/storefront-key.controller.js";
import {
  assignableRoleListQuerySchema,
  assignableRoleListResponseSchema,
  createInvitationBodySchema,
  createOrganizationBodySchema,
  deletedResponseSchema,
  invitationListResponseSchema,
  invitationParamsSchema,
  invitationResponseSchema,
  memberListResponseSchema,
  memberParamsSchema,
  memberResponseSchema,
  organizationIdParamsSchema,
  organizationListQuerySchema,
  organizationListResponseSchema,
  organizationResponseSchema,
  removedResponseSchema,
  updateMemberBodySchema,
  updateOrganizationBodySchema,
  createStorefrontKeyBodySchema,
  storefrontKeyListQuerySchema,
  storefrontKeyListResponseSchema,
  storefrontKeyParamsSchema,
  storefrontKeyResponseSchema,
} from "../../models/admin/organization.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import type { MembershipStatus } from "../../generated/prisma/enums.js";
import {
  invitationListQuerySchema,
  membershipListQuerySchema,
} from "../../models/admin/organization.schemas.js";

/**
 * Organisations, their members and their invitations (M33 T33.4c).
 *
 * ## Every `:id` route asks `assertMayAdministerOrganization` first
 *
 * The permission gate above each handler answers "may you administer members",
 * and since T33.4b that is an answer about the organisation you are ACTING in.
 * Every route here names a different organisation in its path. Without the
 * second check an organisation admin passes the gate on their own role and then
 * edits somebody else's company — which is exactly AC2, and exactly what the
 * breakdown means by "the cross-org attempt must be written per endpoint,
 * because that is where a missed scope check hides".
 *
 * `test/endpoint/_meta/organization-scope.test.ts` asserts that every handler
 * under `/organizations/:id` calls it, so a fourteenth endpoint added later
 * cannot quietly skip it. The same treatment T33.3c gave the record-scope rule.
 *
 * ## Creating and listing are platform-administrator acts
 *
 * There is no organisation to act inside before one exists, so `POST` is
 * restricted to a caller acting at root. Listing is too: an organisation admin
 * enumerating every tenant is the disclosure T33.4b spent an error message
 * preventing.
 */
/** The audit row of one change to a member, kept by the organisation it happened in. */
function auditMemberChange(
  request: FastifyRequest,
  organizationId: string,
  action: Parameters<typeof recordAudit>[0]["action"],
  metadata: Record<string, string | number | boolean | null>,
) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.Organization,
      targetId: organizationId,
      organizationId,
      metadata,
    },
    request.log,
  );
}

export default function adminOrganizationRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const tag = "admin-organizations";
  const sec = [{ cookieAuth: [] }];
  const errors = {
    401: errorRef,
    403: errorRef,
    404: errorRef,
    409: errorRef,
    410: errorRef,
    422: errorRef,
  };

  const list = fastify.requirePermission("organizations.list", "GET /admin/organizations");
  const view = fastify.requirePermission("organizations.view", "GET /admin/organizations/:id");
  const create = fastify.requirePermission("organizations.create", "POST /admin/organizations");
  const edit = fastify.requirePermission("organizations.edit", "PATCH /admin/organizations/:id");
  const destroy = fastify.requirePermission(
    "organizations.destroy",
    "DELETE /admin/organizations/:id",
  );
  const memberList = fastify.requirePermission(
    "memberships.list",
    "GET /admin/organizations/:id/members",
  );
  const memberEdit = fastify.requirePermission(
    "memberships.edit",
    "PATCH /admin/organizations/:id/members/:userId",
  );
  const memberRemove = fastify.requirePermission(
    "memberships.destroy",
    "DELETE /admin/organizations/:id/members/:userId",
  );
  const inviteList = fastify.requirePermission(
    "memberships.view",
    "GET /admin/organizations/:id/invitations",
  );
  const inviteCreate = fastify.requirePermission(
    "memberships.create",
    "POST /admin/organizations/:id/invitations",
  );
  const inviteRevoke = fastify.requirePermission(
    "memberships.destroy",
    "DELETE /admin/organizations/:id/invitations/:invitationId",
  );
  // Storefront keys ride the organisation's own permissions (#1106): reading
  // them is viewing the organisation, and issuing or revoking one is editing it.
  const storefrontKeyList = fastify.requirePermission(
    "organizations.view",
    "GET /admin/organizations/:id/storefront-keys",
  );
  const storefrontKeyCreate = fastify.requirePermission(
    "organizations.edit",
    "POST /admin/organizations/:id/storefront-keys",
  );
  const storefrontKeyRevoke = fastify.requirePermission(
    "organizations.edit",
    "DELETE /admin/organizations/:id/storefront-keys/:keyId",
  );

  fastify.get<{ Querystring: PageRequest & { q?: string } }>(
    "/organizations",
    {
      onRequest: list,
      schema: {
        tags: [tag],
        summary: "List organizations (paginated)",
        operationId: "listOrganizations",
        "x-instance-only": "root",
        description:
          "Platform administrators only — an organization admin enumerating every tenant is the " +
          "disclosure the acting-organization refusal exists to prevent.",
        security: sec,
        querystring: organizationListQuerySchema,
        response: { 200: organizationListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertPlatformAdmin(request.adminUser!, "organizations.list");
      return reply.code(200).send(await listOrganizations(request.query, request.query.q));
    },
  );

  fastify.post<{ Body: OrganizationBody }>(
    "/organizations",
    {
      onRequest: [create, platformOnly("organizations.create")],
      schema: {
        tags: [tag],
        summary: "Create an organization",
        operationId: "createOrganization",
        description:
          "Platform administrators only: there is no organization to act inside before one exists. " +
          "`isRoot` is never settable — exactly one root exists and the database refuses a second.",
        security: sec,
        body: createOrganizationBodySchema,
        response: { 201: organizationResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const result = await createOrganization(request.body);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.OrganizationCreate,
          targetType: AuditTargetType.Organization,
          targetId: result.organization.id,
          metadata: { key: result.organization.key },
        },
        request.log,
      );
      return reply.code(201).send(result);
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/organizations/:id",
    {
      onRequest: view,
      schema: {
        tags: [tag],
        summary: "One organization",
        operationId: "getOrganization",
        security: sec,
        params: organizationIdParamsSchema,
        response: { 200: organizationResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertMayAdministerOrganization(request.adminUser!, request.params.id);
      return reply.code(200).send(await getOrganization(request.params.id));
    },
  );

  fastify.patch<{ Params: { id: string }; Body: OrganizationBody }>(
    "/organizations/:id",
    {
      onRequest: edit,
      schema: {
        tags: [tag],
        summary: "Update an organization",
        operationId: "updateOrganization",
        description:
          "The root organization is editable, except for its `key` and `status`: the key is an " +
          "address the code uses, and suspending root would suspend every account at once. " +
          "Only a platform administrator changes any organization's `key` or `status` (403 " +
          "otherwise); an organization's own administrator edits its name and details.",
        security: sec,
        params: organizationIdParamsSchema,
        body: updateOrganizationBodySchema,
        response: { 200: organizationResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertMayAdministerOrganization(request.adminUser!, request.params.id);
      // F-032: the key is the address every client of the tenant sends, and the
      // status suspends every member at once. Those are the platform's to
      // change, not the tenant's own administrator's; the name and the contact
      // details stay theirs.
      if (request.body.key !== undefined || request.body.status !== undefined) {
        assertPlatformAdmin(request.adminUser!, "organizations.edit");
      }
      const result = await updateOrganization(request.params.id, request.body, request.user.userId);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.OrganizationUpdate,
          targetType: AuditTargetType.Organization,
          targetId: request.params.id,
          organizationId: request.params.id,
          metadata: {
            fields: Object.keys(request.body),
            // The two that decide who can get in, as values.
            ...(request.body.key !== undefined ? { key: result.organization.key } : {}),
            ...(request.body.status !== undefined ? { status: result.organization.status } : {}),
          },
        },
        request.log,
      );
      return reply.code(200).send(result);
    },
  );

  fastify.delete<{ Params: { id: string } }>(
    "/organizations/:id",
    {
      onRequest: destroy,
      schema: {
        tags: [tag],
        summary: "Delete an organization",
        operationId: "deleteOrganization",
        description: "The root organization cannot be deleted — a database trigger refuses it.",
        security: sec,
        params: organizationIdParamsSchema,
        response: { 200: deletedResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertMayAdministerOrganization(request.adminUser!, request.params.id);
      const { organization } = await getOrganization(request.params.id);
      const result = await deleteOrganization(request.params.id);
      // Kept by the instance: the company's own log goes with the company.
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.OrganizationDelete,
          targetType: AuditTargetType.Organization,
          targetId: request.params.id,
          organizationId: ROOT_ORGANIZATION_ID,
          metadata: { key: organization.key },
        },
        request.log,
      );
      return reply.code(200).send(result);
    },
  );

  fastify.get<{ Params: { id: string }; Querystring: PageRequest }>(
    "/organizations/:id/members",
    {
      onRequest: memberList,
      schema: {
        tags: [tag],
        summary: "The people in an organization (paginated)",
        operationId: "listOrganizationMembers",
        security: sec,
        params: organizationIdParamsSchema,
        querystring: membershipListQuerySchema,
        response: { 200: memberListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertMayAdministerOrganization(request.adminUser!, request.params.id);
      return reply.code(200).send(await listMembers(request.params.id, request.query));
    },
  );

  fastify.get<{ Params: { id: string }; Querystring: { page: number; pageSize: number } }>(
    "/organizations/:id/assignable-roles",
    {
      onRequest: memberList,
      preHandler: (
        request: FastifyRequest<{ Params: { id: string } }>,
        _reply: FastifyReply,
        done: HookHandlerDoneFunction,
      ) => {
        assertMayAdministerOrganization(request.adminUser!, request.params.id);
        done();
      },
      schema: {
        tags: [tag],
        summary: "The roles the caller may give a member or an invitation here",
        operationId: "listAssignableRoles",
        description:
          "What `PATCH …/members/{userId}` and `POST …/invitations` accept as `roleId` from this " +
          "caller: a role they outrank here that carries nothing they do not hold where they are " +
          "acting. Send the same `X-Organization` as the write. Empty when there is none. In the " +
          "roles' own order.",
        security: sec,
        params: organizationIdParamsSchema,
        querystring: assignableRoleListQuerySchema,
        response: {
          200: assignableRoleListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAssignableRoles,
  );

  fastify.patch<{
    Params: { id: string; userId: string };
    Body: { roleId?: string | null; status?: MembershipStatus; expiresAt?: string | null };
  }>(
    "/organizations/:id/members/:userId",
    {
      onRequest: memberEdit,
      schema: {
        tags: [tag],
        summary: "Change a member's role, suspend/reactivate them, or bound their membership",
        operationId: "updateOrganizationMember",
        description:
          "Refused when it would leave the organization with no administrator — demoting the last " +
          "one locks it exactly as removing them would.",
        security: sec,
        params: memberParamsSchema,
        body: updateMemberBodySchema,
        response: { 200: memberResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertMayAdministerOrganization(request.adminUser!, request.params.id);
      const { id, userId } = request.params;
      const { status, expiresAt, roleId } = request.body;
      // One write for the three (F-299): a refusal of any of them leaves none
      // of the others standing behind the error. `expiresAt` and `roleId` may
      // legitimately be null, so presence decides.
      const { member, before } = await updateMember(
        id,
        userId,
        {
          ...(status !== undefined ? { status } : {}),
          ...(expiresAt !== undefined
            ? { expiresAt: expiresAt === null ? null : new Date(expiresAt) }
            : {}),
          ...(roleId !== undefined ? { roleId } : {}),
        },
        request.adminUser!,
      );
      const result = { member };
      if (status !== undefined) {
        await auditMemberChange(request, id, AuditAction.OrganizationMemberStatusChange, {
          userId,
          status,
        });
      }
      if (expiresAt !== undefined) {
        await auditMemberChange(request, id, AuditAction.MembershipExpiry, { userId, expiresAt });
      }
      if (roleId !== undefined) {
        await auditMemberChange(request, id, AuditAction.OrganizationMemberRoleChange, {
          userId,
          before: before.roleId,
          after: roleId,
        });
      }
      return reply.code(200).send(result);
    },
  );

  fastify.delete<{ Params: { id: string; userId: string } }>(
    "/organizations/:id/members/:userId",
    {
      onRequest: memberRemove,
      schema: {
        tags: [tag],
        summary: "Remove somebody from an organization",
        operationId: "removeOrganizationMember",
        description:
          "Refused for the root organization: every account is enrolled there by a database " +
          "trigger, so removal would lock the person out of the instance. Suspend instead.",
        security: sec,
        params: memberParamsSchema,
        response: { 200: removedResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertMayAdministerOrganization(request.adminUser!, request.params.id);
      const { id, userId } = request.params;
      const result = await removeMember(id, userId, request.user.userId);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.OrganizationMemberRemove,
          targetType: AuditTargetType.Organization,
          targetId: id,
          organizationId: id,
          metadata: { userId },
        },
        request.log,
      );
      return reply.code(200).send(result);
    },
  );

  fastify.get<{ Params: { id: string }; Querystring: PageRequest }>(
    "/organizations/:id/invitations",
    {
      onRequest: inviteList,
      schema: {
        tags: [tag],
        summary: "Invitations for an organization (paginated)",
        operationId: "listOrganizationInvitations",
        description:
          "Accepted and revoked invitations are kept as history, so this grows with every invite " +
          "ever sent. Never carries the token — that leaves the system once, by email.",
        security: sec,
        params: organizationIdParamsSchema,
        querystring: invitationListQuerySchema,
        response: { 200: invitationListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertMayAdministerOrganization(request.adminUser!, request.params.id);
      return reply.code(200).send(await listInvitations(request.params.id, request.query));
    },
  );

  fastify.post<{ Params: { id: string }; Body: { email: string; roleId?: string | null } }>(
    "/organizations/:id/invitations",
    {
      onRequest: inviteCreate,
      schema: {
        tags: [tag],
        summary: "Invite somebody to an organization",
        operationId: "createOrganizationInvitation",
        description:
          "Emails a single-use, expiring token bound to this organization and this address. The " +
          "response never contains it. One pending invitation per address: revoke before re-inviting.",
        security: sec,
        params: organizationIdParamsSchema,
        body: createInvitationBodySchema,
        response: { 201: invitationResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertMayAdministerOrganization(request.adminUser!, request.params.id);
      const result = await inviteToOrganization({
        organizationId: request.params.id,
        email: request.body.email,
        roleId: request.body.roleId ?? null,
        invitedBy: request.adminUser!,
        acceptUrlBase: `${fastify.config.PUBLIC_APP_URL}/organizations/invitations`,
      });
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.OrganizationInvitationCreate,
          targetType: AuditTargetType.Organization,
          targetId: request.params.id,
          organizationId: request.params.id,
          metadata: {
            invitationId: result.invitation.id,
            roleId: request.body.roleId ?? null,
          },
        },
        request.log,
      );
      return reply.code(201).send(result);
    },
  );

  fastify.delete<{ Params: { id: string; invitationId: string } }>(
    "/organizations/:id/invitations/:invitationId",
    {
      onRequest: inviteRevoke,
      schema: {
        tags: [tag],
        summary: "Revoke a pending invitation",
        operationId: "revokeOrganizationInvitation",
        description:
          "Refused once accepted: revoking then would read as “access removed” while the " +
          "membership stands. Remove the member instead.",
        security: sec,
        params: invitationParamsSchema,
        response: { 200: invitationResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      assertMayAdministerOrganization(request.adminUser!, request.params.id);
      const result = await revokeInvitation(request.params.id, request.params.invitationId);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.OrganizationInvitationRevoke,
          targetType: AuditTargetType.Organization,
          targetId: request.params.id,
          organizationId: request.params.id,
          metadata: { invitationId: request.params.invitationId },
        },
        request.log,
      );
      return reply.code(200).send(result);
    },
  );

  fastify.get<{ Params: { id: string }; Querystring: PageRequest }>(
    "/organizations/:id/storefront-keys",
    {
      onRequest: storefrontKeyList,
      // The organisation in the path must be one the caller may administer.
      // Here, in the route, so the convention test next door can see it.
      preHandler: (
        request: FastifyRequest<{ Params: { id: string } }>,
        _reply: FastifyReply,
        done: HookHandlerDoneFunction,
      ) => {
        assertMayAdministerOrganization(request.adminUser!, request.params.id);
        done();
      },
      schema: {
        tags: [tag],
        summary: "Storefront keys for an organization (paginated)",
        operationId: "listStorefrontKeys",
        description:
          "The values a storefront sends as `x-storefront-key` to say which organization a " +
          "public request is for (#1106). Public by design and granting nothing, so each key is " +
          "shown on every read. Revoked keys stay listed as history.",
        security: sec,
        params: organizationIdParamsSchema,
        querystring: storefrontKeyListQuerySchema,
        response: {
          200: storefrontKeyListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getStorefrontKeys,
  );

  fastify.post<{ Params: { id: string }; Body: { label: string } }>(
    "/organizations/:id/storefront-keys",
    {
      onRequest: storefrontKeyCreate,
      // The organisation in the path must be one the caller may administer.
      // Here, in the route, so the convention test next door can see it.
      preHandler: (
        request: FastifyRequest<{ Params: { id: string } }>,
        _reply: FastifyReply,
        done: HookHandlerDoneFunction,
      ) => {
        assertMayAdministerOrganization(request.adminUser!, request.params.id);
        done();
      },
      schema: {
        tags: [tag],
        summary: "Issue a storefront key",
        operationId: "issueStorefrontKey",
        description:
          "Mints a random key for one storefront of this organization. A public request that " +
          "sends it reads this organization's catalogue and content, and its cart belongs here. " +
          "It is not a credential: it grants no capability, and no admin or account route reads it.",
        security: sec,
        params: organizationIdParamsSchema,
        body: createStorefrontKeyBodySchema,
        response: {
          201: storefrontKeyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postStorefrontKey,
  );

  fastify.delete<{ Params: { id: string; keyId: string } }>(
    "/organizations/:id/storefront-keys/:keyId",
    {
      onRequest: storefrontKeyRevoke,
      // The organisation in the path must be one the caller may administer.
      // Here, in the route, so the convention test next door can see it.
      preHandler: (
        request: FastifyRequest<{ Params: { id: string } }>,
        _reply: FastifyReply,
        done: HookHandlerDoneFunction,
      ) => {
        assertMayAdministerOrganization(request.adminUser!, request.params.id);
        done();
      },
      schema: {
        tags: [tag],
        summary: "Revoke a storefront key",
        operationId: "revokeStorefrontKey",
        description:
          "From the next request on, a storefront sending this key is refused with " +
          "`400 storefront.unknown_key`, the same answer as for a key that never existed. " +
          "Idempotent: revoking a revoked key returns it as it stands.",
        security: sec,
        params: storefrontKeyParamsSchema,
        response: {
          200: storefrontKeyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteStorefrontKey,
  );
}
