import type { FastifyInstance } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  deleteEntryPriceForAdmin,
  listEntryPricesForAdmin,
  saveEntryPriceForAdmin,
  type EntryPriceBody,
} from "../../services/catalog/entry-price-admin.service.js";
import {
  entryPriceListResponseSchema,
  entryPriceParamsSchema,
  entryPriceResponseSchema,
  saveEntryPriceBodySchema,
} from "../../models/catalog/entry-price.schemas.js";
import { entryIdParamsSchema } from "../../models/content/content-entry.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { entryPriceListQuerySchema } from "../../models/catalog/entry-price.schemas.js";

/**
 * Authored per-currency prices for an entry (M29 T29.9), under `/admin/entries`
 * and the same `content:manage` capability as the entry itself — a price is
 * part of the piece, not a separate resource with its own permission.
 *
 * PUT is idempotent per (entry, currency, price list): re-sending replaces the
 * row rather than creating a second one, which is what a "save" button wants.
 */
export default function adminEntryPriceRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_view = fastify.requirePermission("content_types.view", "content_types.view");
  const can_edit = fastify.requirePermission("content_types.edit", "content_types.edit");
  const can_destroy = fastify.requirePermission("content_types.destroy", "content_types.destroy");

  const tag = "admin-content";
  const sec = [{ cookieAuth: [] }];
  const errors = { 401: errorRef, 403: errorRef, 404: errorRef, 409: errorRef, 422: errorRef };

  fastify.get<{ Params: { id: string }; Querystring: PageRequest }>(
    "/:id/prices",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "List an entry's authored prices (paginated)",
        operationId: "listEntryPrices",
        security: sec,
        params: entryIdParamsSchema,
        querystring: entryPriceListQuerySchema,
        response: { 200: entryPriceListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) =>
      reply
        .code(200)
        .send(
          await listEntryPricesForAdmin(
            request.params.id,
            adminAccess(request.adminUser!, "content.view"),
            request.query,
          ),
        ),
  );

  fastify.put<{ Params: { id: string }; Body: EntryPriceBody }>(
    "/:id/prices",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Set an entry's price in one currency",
        operationId: "setEntryPrice",
        description:
          "An authored price is returned verbatim by the catalog for that currency — never " +
          "converted, never flagged approximate. `amountMinor` is an integer number of the " +
          "currency's minor units, and `compareAtMinor` must not be below it.",
        security: sec,
        params: entryIdParamsSchema,
        body: saveEntryPriceBodySchema,
        response: { 200: entryPriceResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const price = await saveEntryPriceForAdmin(
        request.params.id,
        request.body,
        adminAccess(request.adminUser!, "content.manage"),
      );
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.EntryPriceWrite,
          targetType: AuditTargetType.Entry,
          targetId: request.params.id,
          metadata: { currencyCode: price.currencyCode, amountMinor: price.amountMinor },
        },
        request.log,
      );
      return reply.code(200).send({ price });
    },
  );

  fastify.delete<{ Params: { id: string; priceId: string } }>(
    "/:id/prices/:priceId",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Remove an authored price (the base price takes over again)",
        operationId: "deleteEntryPrice",
        security: sec,
        params: entryPriceParamsSchema,
        response: { 204: { type: "null" }, ...errors },
      },
    },
    async (request, reply) => {
      await deleteEntryPriceForAdmin(
        request.params.id,
        request.params.priceId,
        adminAccess(request.adminUser!, "content.manage"),
      );
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.EntryPriceWrite,
          targetType: AuditTargetType.Entry,
          targetId: request.params.id,
          metadata: { deleted: request.params.priceId },
        },
        request.log,
      );
      return reply.code(204).send();
    },
  );
}
