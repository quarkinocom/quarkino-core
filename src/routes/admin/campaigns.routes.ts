import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  createCampaignForAdmin,
  deleteCampaignForAdmin,
  listCampaignsForAdmin,
  updateCampaignForAdmin,
  withTargetNames,
  type CampaignBody,
} from "../../services/commerce/campaign-admin.service.js";
import {
  campaignIdParamsSchema,
  campaignListResponseSchema,
  campaignResponseSchema,
  createCampaignBodySchema,
  updateCampaignBodySchema,
} from "../../models/commerce/campaign.schemas.js";
import { getAdminCampaign } from "../../controllers/commerce/admin-record-reads.controller.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { campaignListQuerySchema } from "../../models/commerce/campaign.schemas.js";

/**
 * Campaigns (M29 T29.11), behind `coupons:manage` — a scheduled sale is the
 * same kind of commercial decision as a coupon, and the same people run both.
 *
 * Every write is audited with the before/after values: "who put the bags on
 * sale at 40%, and when" is a question that gets asked after the fact.
 */
export default function adminCampaignRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("coupons.list", "coupons.list");
  const can_create = instanceWrite(fastify, "coupons.create", "coupons.create");
  const can_edit = instanceWrite(fastify, "coupons.edit", "coupons.edit");
  const can_destroy = instanceWrite(fastify, "coupons.destroy", "coupons.destroy");

  const tag = "admin-commerce";
  const sec = [{ cookieAuth: [] }];
  const errors = { 401: errorRef, 403: errorRef, 404: errorRef, 409: errorRef, 422: errorRef };

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: can_list,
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
        summary: "List campaigns (paginated)",
        operationId: "listCampaigns",
        security: sec,
        querystring: campaignListQuerySchema,
        response: { 200: campaignListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) =>
      reply.code(200).send(
        await listCampaignsForAdmin(request.query, {
          ...adminAccess(request.adminUser!, "coupons.list"),
          locale: await resolveRequestLocale(request),
        }),
      ),
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "Get one campaign",
        operationId: "getCampaign",
        "x-stability": "experimental",
        description:
          "The item the list shows, so a link to one sale opens without paging the list " +
          "(#129). Behind the list's own permission.",
        security: sec,
        params: campaignIdParamsSchema,
        response: { 200: campaignResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getAdminCampaign,
  );

  fastify.post<{ Body: CampaignBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a campaign",
        operationId: "createCampaign",
        description:
          "A PERCENT campaign's `value` is in basis points (1500 = 15%) and is refused above " +
          "the shop's `campaigns_max_discount_percent` rule; campaigns that stack never take off more than it together. FIXED and PRICE_OVERRIDE are minor " +
          "units and must name a currency. A targeted scope needs at least one target.",
        security: sec,
        body: createCampaignBodySchema,
        response: { 201: campaignResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const campaign = await createCampaignForAdmin(request.body);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.CampaignWrite,
          targetType: AuditTargetType.Campaign,
          targetId: campaign.id,
          metadata: { key: campaign.key, after: campaign as unknown as object },
        },
        request.log,
      );
      const [named] = await withTargetNames(
        [campaign],
        adminAccess(request.adminUser!, "coupons.create"),
      );
      return reply.code(201).send({ campaign: named });
    },
  );

  fastify.patch<{ Params: { id: string }; Body: Partial<CampaignBody> }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a campaign",
        operationId: "updateCampaign",
        security: sec,
        params: campaignIdParamsSchema,
        body: updateCampaignBodySchema,
        response: { 200: campaignResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const { before, after } = await updateCampaignForAdmin(request.params.id, request.body);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.CampaignWrite,
          targetType: AuditTargetType.Campaign,
          targetId: after.id,
          // Before AND after: a sale's terms are exactly what gets questioned.
          metadata: {
            key: after.key,
            before: before as unknown as object,
            after: after as unknown as object,
          },
        },
        request.log,
      );
      const [named] = await withTargetNames(
        [after],
        adminAccess(request.adminUser!, "coupons.edit"),
      );
      return reply.code(200).send({ campaign: named });
    },
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a campaign",
        operationId: "deleteCampaign",
        security: sec,
        params: campaignIdParamsSchema,
        response: { 204: { type: "null" }, ...errors },
      },
    },
    async (request, reply) => {
      await deleteCampaignForAdmin(request.params.id);
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.CampaignWrite,
          targetType: AuditTargetType.Campaign,
          targetId: request.params.id,
          metadata: { deleted: true },
        },
        request.log,
      );
      return reply.code(204).send();
    },
  );
}
