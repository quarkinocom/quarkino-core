import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  listStock,
  type StockOverviewQuery,
} from "../../services/inventory/stock-overview.service.js";
import {
  abandonStocktakeForAdmin,
  completeStocktakeForAdmin,
  getStocktake,
  listStocktakeLines,
  listStocktakes,
  openStocktakeForAdmin,
  recordCountsForAdmin,
  type StocktakeLineQuery,
  type StocktakeListQuery,
} from "../../services/inventory/stocktake-admin.service.js";
import type { StocktakeLineCount } from "../../services/inventory/stocktake.service.js";

/** Stock across products, and the count of it (D5 of #1470). */

export async function getStock(
  request: FastifyRequest<{ Querystring: StockOverviewQuery }>,
  reply: FastifyReply,
) {
  return reply.send(
    await listStock(request.query, adminAccess(request.adminUser!, "inventory.view")),
  );
}

export async function getStocktakes(
  request: FastifyRequest<{ Querystring: StocktakeListQuery }>,
  reply: FastifyReply,
) {
  return reply.send(
    await listStocktakes(request.query, adminAccess(request.adminUser!, "stocktake.list")),
  );
}

export async function postStocktake(
  request: FastifyRequest<{
    Body: { note?: string | null; stockLocationId?: string; productUnitIds?: string[] };
  }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send(
      await openStocktakeForAdmin(
        request.body,
        adminAccess(request.adminUser!, "stocktake.create"),
        request.adminUser!.id,
      ),
    );
}

export async function getStocktakeById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.send(
    await getStocktake(request.params.id, adminAccess(request.adminUser!, "stocktake.view")),
  );
}

export async function getStocktakeLines(
  request: FastifyRequest<{ Params: { id: string }; Querystring: StocktakeLineQuery }>,
  reply: FastifyReply,
) {
  return reply.send(
    await listStocktakeLines(
      request.params.id,
      request.query,
      adminAccess(request.adminUser!, "stocktake.view"),
    ),
  );
}

export async function putStocktakeCounts(
  request: FastifyRequest<{ Params: { id: string }; Body: { counts: StocktakeLineCount[] } }>,
  reply: FastifyReply,
) {
  return reply.send(
    await recordCountsForAdmin(
      request.params.id,
      request.body.counts,
      adminAccess(request.adminUser!, "stocktake.edit"),
      request.adminUser!.id,
    ),
  );
}

export async function postStocktakeComplete(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.send(
    await completeStocktakeForAdmin(
      request.params.id,
      adminAccess(request.adminUser!, "stocktake.process"),
      request.adminUser!.id,
    ),
  );
}

export async function postStocktakeAbandon(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.send(
    await abandonStocktakeForAdmin(
      request.params.id,
      adminAccess(request.adminUser!, "stocktake.edit"),
      request.adminUser!.id,
    ),
  );
}
