import type { FastifyInstance } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import { instanceOnly, instanceWrite } from "../../plugins/instance-guard.js";
import {
  createCustomerGroupForAdmin,
  createPriceListForAdmin,
  deleteCustomerGroupForAdmin,
  deletePriceListForAdmin,
  listCustomerGroupsForAdmin,
  listGroupsForUserForAdmin,
  listPriceListsForAdmin,
  setUserGroupMembership,
  updateCustomerGroupForAdmin,
  updatePriceListForAdmin,
  type CustomerGroupBody,
  type PriceListBody,
} from "../../services/commerce/customer-group-admin.service.js";
import {
  customerGroupListResponseSchema,
  customerGroupMembershipResponseSchema,
  customerGroupResponseSchema,
  createCustomerGroupBodySchema,
  groupIdParamsSchema,
  membershipBodySchema,
  priceListListResponseSchema,
  priceListQuerySchema,
  priceListResponseSchema,
  createPriceListBodySchema,
  updateCustomerGroupBodySchema,
  updatePriceListBodySchema,
  userIdParamsSchema,
} from "../../models/commerce/customer-group.schemas.js";
import {
  getAdminCustomerGroup,
  getAdminPriceList,
} from "../../controllers/commerce/admin-record-reads.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import { customerGroupListQuerySchema } from "../../models/commerce/customer-group.schemas.js";

/**
 * Customer groups and price lists (M29 T29.10).
 *
 * Split by capability on purpose: the segments and their price lists are shop
 * configuration (`settings:manage`), while putting a *person* into a segment is
 * a customer-record change (`users:manage`) — the same split the rest of the
 * admin uses, so neither role can quietly do the other's job.
 */
export default function adminCustomerGroupRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const tag = "admin-commerce";
  const sec = [{ cookieAuth: [] }];
  const errors = { 401: errorRef, 403: errorRef, 404: errorRef, 409: errorRef, 422: errorRef };
  // The split the file already made, in the new vocabulary: a segment and its
  // price lists are shop configuration; putting a PERSON into one is a customer
  // record change.
  const settings = instanceWrite(fastify, "customer_groups.edit", "admin/commerce/groups");
  const users = [
    fastify.requirePermission("users.edit", "admin/commerce/users/:id/groups"),
    instanceOnly("users.edit", "user.instance_only"),
  ];
  // The READS, which this file did not have. It minted only the two write
  // guards above and put them on its GETs as well, so listing the segments
  // asked for the right to rewrite them and reading a customer's memberships
  // asked for the right to edit the customer. Both halves resolve to the same
  // coarse capability today — `settings:manage` and `users:manage` — so nothing
  // behaves differently either way, and nothing would have, which is why this
  // had to be read rather than tested.
  const settings_read = fastify.requirePermission("customer_groups.list", "admin/commerce/groups");
  const users_read = [
    fastify.requirePermission("users.view", "admin/commerce/users/:id/groups"),
    instanceOnly("users.view", "user.instance_only"),
  ];

  fastify.get<{ Querystring: PageRequest }>(
    "/groups",
    {
      onRequest: settings_read,
      schema: {
        tags: [tag],
        summary: "List customer groups (paginated)",
        operationId: "listCustomerGroups",
        security: sec,
        querystring: customerGroupListQuerySchema,
        response: { 200: customerGroupListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) =>
      reply
        .code(200)
        .send(
          await listCustomerGroupsForAdmin(
            request.query,
            adminAccess(request.adminUser!, "customer_groups.list"),
          ),
        ),
  );

  fastify.get<{ Params: { id: string } }>(
    "/groups/:id",
    {
      onRequest: settings_read,
      schema: {
        tags: [tag],
        summary: "Get one customer group",
        operationId: "getCustomerGroup",
        "x-stability": "experimental",
        description: "The item the list shows, with its `memberCount` (#129).",
        security: sec,
        params: groupIdParamsSchema,
        response: { 200: customerGroupResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getAdminCustomerGroup,
  );

  fastify.post<{ Body: CustomerGroupBody }>(
    "/groups",
    {
      onRequest: settings,
      schema: {
        tags: [tag],
        summary: "Create a customer group",
        operationId: "createCustomerGroup",
        description:
          "Marking a group default demotes the previous one in the same transaction — an " +
          "instance always has exactly one place to put a guest.",
        security: sec,
        body: createCustomerGroupBodySchema,
        response: { 201: customerGroupResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const group = await createCustomerGroupForAdmin(request.body);
      await audit(request, AuditAction.CustomerGroupWrite, group.id, { key: group.key });
      return reply.code(201).send({ group });
    },
  );

  fastify.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    "/groups/:id",
    {
      onRequest: settings,
      schema: {
        tags: [tag],
        summary: "Update a customer group",
        operationId: "updateCustomerGroup",
        security: sec,
        params: groupIdParamsSchema,
        body: updateCustomerGroupBodySchema,
        response: { 200: customerGroupResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const group = await updateCustomerGroupForAdmin(request.params.id, request.body);
      await audit(request, AuditAction.CustomerGroupWrite, group.id, { key: group.key });
      return reply.code(200).send({ group });
    },
  );

  fastify.delete<{ Params: { id: string } }>(
    "/groups/:id",
    {
      onRequest: settings,
      schema: {
        tags: [tag],
        summary: "Delete a customer group",
        operationId: "deleteCustomerGroup",
        description:
          "Refused with 409 while members or price lists still point at it, and always for " +
          "the default group.",
        security: sec,
        params: groupIdParamsSchema,
        response: { 204: { type: "null" }, ...errors },
      },
    },
    async (request, reply) => {
      await deleteCustomerGroupForAdmin(request.params.id);
      await audit(request, AuditAction.CustomerGroupWrite, request.params.id, { deleted: true });
      return reply.code(204).send();
    },
  );

  fastify.get<{ Params: { userId: string } }>(
    "/customers/:userId/groups",
    {
      onRequest: users_read,
      schema: {
        tags: [tag],
        summary: "List a customer's groups (strongest first)",
        operationId: "listCustomerGroupMemberships",
        security: sec,
        params: userIdParamsSchema,
        response: { 200: customerGroupMembershipResponseSchema, ...errors },
      },
    },
    async (request, reply) =>
      reply.code(200).send(await listGroupsForUserForAdmin(request.params.userId)),
  );

  fastify.put<{ Params: { userId: string }; Body: { groupKey: string; member: boolean } }>(
    "/customers/:userId/groups",
    {
      onRequest: users,
      schema: {
        tags: [tag],
        summary: "Add or remove a customer's group membership",
        operationId: "setCustomerGroupMembership",
        security: sec,
        params: userIdParamsSchema,
        body: membershipBodySchema,
        response: { 200: customerGroupMembershipResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const result = await setUserGroupMembership(
        request.params.userId,
        request.body.groupKey,
        request.body.member,
      );
      await audit(request, AuditAction.CustomerGroupAssign, request.params.userId, {
        groupKey: request.body.groupKey,
        member: request.body.member,
      });
      return reply.code(200).send(result);
    },
  );

  fastify.get<{ Querystring: { groupId?: string; currencyCode?: string } & PageRequest }>(
    "/price-lists",
    {
      onRequest: settings_read,
      config: {
        listCounts: {
          running: { state: "running" },
          scheduled: { state: "scheduled" },
          ended: { state: "ended" },
          off: { state: "off" },
        },
      },
      schema: {
        tags: [tag],
        summary: "List price lists (paginated)",
        operationId: "listPriceLists",
        security: sec,
        querystring: priceListQuerySchema,
        response: { 200: priceListListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => reply.code(200).send(await listPriceListsForAdmin(request.query)),
  );

  fastify.get<{ Params: { id: string } }>(
    "/price-lists/:id",
    {
      onRequest: settings_read,
      schema: {
        tags: [tag],
        summary: "Get one price list",
        operationId: "getPriceList",
        "x-stability": "experimental",
        description: "The item the list shows (#129).",
        security: sec,
        params: groupIdParamsSchema,
        response: { 200: priceListResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getAdminPriceList,
  );

  fastify.post<{ Body: PriceListBody }>(
    "/price-lists",
    {
      onRequest: settings,
      schema: {
        tags: [tag],
        summary: "Create a price list",
        operationId: "createPriceList",
        description:
          "A list with no `groupId` applies to every buyer. When two lists match the same " +
          "moment the higher `priority` wins; ties go to the newest, then to the lowest id.",
        security: sec,
        body: createPriceListBodySchema,
        response: { 201: priceListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const priceList = await createPriceListForAdmin(request.body);
      await audit(
        request,
        AuditAction.PriceListWrite,
        priceList.id,
        { key: priceList.key },
        AuditTargetType.PriceList,
      );
      return reply.code(201).send({ priceList });
    },
  );

  fastify.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    "/price-lists/:id",
    {
      onRequest: settings,
      schema: {
        tags: [tag],
        summary: "Update a price list",
        operationId: "updatePriceList",
        security: sec,
        params: groupIdParamsSchema,
        body: updatePriceListBodySchema,
        response: { 200: priceListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const priceList = await updatePriceListForAdmin(request.params.id, request.body);
      await audit(
        request,
        AuditAction.PriceListWrite,
        priceList.id,
        { key: priceList.key },
        AuditTargetType.PriceList,
      );
      return reply.code(200).send({ priceList });
    },
  );

  fastify.delete<{ Params: { id: string }; Querystring: { force?: boolean } }>(
    "/price-lists/:id",
    {
      onRequest: settings,
      schema: {
        tags: [tag],
        summary: "Delete a price list (its prices go with it)",
        operationId: "deletePriceList",
        description:
          "A list that still holds prices is refused with 409 `price_list.has_prices`, naming how " +
          "many; `force=true` deletes it and its prices, and the count is recorded in the audit " +
          "log. An empty list is deleted without `force`.",
        security: sec,
        params: groupIdParamsSchema,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { force: { type: "boolean", default: false } },
        },
        response: { 204: { type: "null" }, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const { prices, key } = await deletePriceListForAdmin(request.params.id, {
        force: request.query.force === true,
      });
      await audit(
        request,
        AuditAction.PriceListWrite,
        request.params.id,
        { key, deleted: true, prices },
        AuditTargetType.PriceList,
      );
      return reply.code(204).send();
    },
  );

  async function audit(
    request: { user: { userId: string }; log: Parameters<typeof recordAudit>[1] },
    action: AuditActionValue,
    targetId: string,
    metadata: Record<string, string | number | boolean>,
    targetType: (typeof AuditTargetType)[keyof typeof AuditTargetType] = AuditTargetType.CustomerGroup,
  ) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action,
        targetType,
        targetId,
        metadata,
      },
      request.log,
    );
  }
}
