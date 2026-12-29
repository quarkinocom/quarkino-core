import type { FastifyInstance } from "fastify";
import type {
  StocktakeLineQuery,
  StocktakeListQuery,
} from "../../services/inventory/stocktake-admin.service.js";
import {
  getStock,
  getStocktakeById,
  getStocktakeLines,
  getStocktakes,
  postStocktake,
  postStocktakeAbandon,
  postStocktakeComplete,
  putStocktakeCounts,
} from "../../controllers/admin/stocktake.controller.js";
import type { StockOverviewQuery } from "../../services/inventory/stock-overview.service.js";
import type { StocktakeLineCount } from "../../services/inventory/stocktake.service.js";
import {
  openStocktakeBodySchema,
  recordCountsBodySchema,
  recordCountsResponseSchema,
  stockOverviewQuerySchema,
  stockOverviewResponseSchema,
  stocktakeLineListResponseSchema,
  stocktakeLineQuerySchema,
  stocktakeListQuerySchema,
  stocktakeListResponseSchema,
  stocktakeParamsSchema,
  stocktakeResponseSchema,
} from "../../models/inventory/stocktake.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Stock across products, and the count of it (D5 of #1470).
 *
 * Counting and closing are two permissions (M67 T67.4): `stocktake.edit` enters
 * what was found and `stocktake.process` writes it off.
 */
export default function adminStocktakeRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const common = {
    tags: ["admin-inventory"],
    "x-stability": "experimental",
    security: [{ cookieAuth: [] }],
  } as const;
  const errors = { 400: errorRef, 401: errorRef, 403: errorRef };
  const onOne = { ...errors, 404: errorRef };
  const onOpen = { ...onOne, 409: errorRef, 422: errorRef };

  fastify.get<{ Querystring: StockOverviewQuery }>(
    "/units",
    {
      onRequest: fastify.requirePermission("inventory.view", "GET /admin/inventory/units"),
      schema: {
        ...common,
        summary: "Stock across every product",
        operationId: "listStock",
        description:
          "One row per unit with its stock, its thresholds and the product it is of, the " +
          "emptiest first. `stock=low` is what the low-stock alert counts. A product nobody has " +
          "put in a cart, and whose units nobody has opened, has no unit yet and no row.",
        querystring: stockOverviewQuerySchema,
        response: { 200: stockOverviewResponseSchema, ...errors },
      },
    },
    getStock,
  );

  fastify.get<{ Querystring: StocktakeListQuery }>(
    "/stocktakes",
    {
      onRequest: fastify.requirePermission("stocktake.list", "GET /admin/inventory/stocktakes"),
      schema: {
        ...common,
        summary: "List stocktakes",
        operationId: "listStocktakes",
        description: "Newest first, each with how many of its lines were counted and adjusted.",
        querystring: stocktakeListQuerySchema,
        response: { 200: stocktakeListResponseSchema, ...errors },
      },
    },
    getStocktakes,
  );

  fastify.post<{
    Body: { note?: string | null; stockLocationId?: string; productUnitIds?: string[] };
  }>(
    "/stocktakes",
    {
      onRequest: fastify.requirePermission("stocktake.create", "POST /admin/inventory/stocktakes"),
      schema: {
        ...common,
        summary: "Open a stocktake",
        operationId: "openStocktake",
        description:
          "Writes down what the system believes is on the shelf of one location, line by line: the " +
          "one named, or the organisation's default. Stock goes on " +
          "moving while the count runs; the close takes what moved into account.",
        body: openStocktakeBodySchema,
        response: { 201: stocktakeResponseSchema, ...errors, 409: errorRef, 422: errorRef },
      },
    },
    postStocktake,
  );

  fastify.get<{ Params: { id: string } }>(
    "/stocktakes/:id",
    {
      onRequest: fastify.requirePermission("stocktake.view", "GET /admin/inventory/stocktakes/:id"),
      schema: {
        ...common,
        summary: "One stocktake",
        operationId: "getStocktake",
        description: "Who opened and closed it, and how far the count has got.",
        params: stocktakeParamsSchema,
        response: { 200: stocktakeResponseSchema, ...onOne },
      },
    },
    getStocktakeById,
  );

  fastify.get<{ Params: { id: string }; Querystring: StocktakeLineQuery }>(
    "/stocktakes/:id/lines",
    {
      onRequest: fastify.requirePermission(
        "stocktake.view",
        "GET /admin/inventory/stocktakes/:id/lines",
      ),
      schema: {
        ...common,
        summary: "A stocktake's lines",
        operationId: "listStocktakeLines",
        description:
          "What was expected and what was found; after the close, what moved while the count " +
          "ran and the adjustment that reconciled it.",
        params: stocktakeParamsSchema,
        querystring: stocktakeLineQuerySchema,
        response: { 200: stocktakeLineListResponseSchema, ...onOne },
      },
    },
    getStocktakeLines,
  );

  fastify.put<{ Params: { id: string }; Body: { counts: StocktakeLineCount[] } }>(
    "/stocktakes/:id/counts",
    {
      onRequest: fastify.requirePermission(
        "stocktake.edit",
        "PUT /admin/inventory/stocktakes/:id/counts",
      ),
      schema: {
        ...common,
        summary: "Record what was counted",
        operationId: "recordStocktakeCounts",
        description:
          "Sets the counted quantity of each line named; a recount replaces it. A unit the " +
          "stocktake never listed is refused, and then nothing is recorded. 409 once it is closed.",
        params: stocktakeParamsSchema,
        body: recordCountsBodySchema,
        response: { 200: recordCountsResponseSchema, ...onOpen },
      },
    },
    putStocktakeCounts,
  );

  fastify.post<{ Params: { id: string } }>(
    "/stocktakes/:id/complete",
    {
      onRequest: fastify.requirePermission(
        "stocktake.process",
        "POST /admin/inventory/stocktakes/:id/complete",
      ),
      schema: {
        ...common,
        summary: "Close a stocktake and adjust the stock",
        operationId: "completeStocktake",
        description:
          "Writes one adjustment for each counted line that disagrees, after what moved while " +
          "the count ran. A line nobody counted adjusts nothing. 409 once it is closed.",
        params: stocktakeParamsSchema,
        response: { 200: stocktakeResponseSchema, ...onOpen },
      },
    },
    postStocktakeComplete,
  );

  fastify.post<{ Params: { id: string } }>(
    "/stocktakes/:id/abandon",
    {
      onRequest: fastify.requirePermission(
        "stocktake.edit",
        "POST /admin/inventory/stocktakes/:id/abandon",
      ),
      schema: {
        ...common,
        summary: "Abandon a stocktake",
        operationId: "abandonStocktake",
        description: "Closes it without adjusting anything. It stays in the list.",
        params: stocktakeParamsSchema,
        response: { 200: stocktakeResponseSchema, ...onOne, 409: errorRef },
      },
    },
    postStocktakeAbandon,
  );
}
