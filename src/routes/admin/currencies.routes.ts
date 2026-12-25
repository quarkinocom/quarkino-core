import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  getCurrencies,
  getCurrency,
  getRates,
  patchCurrency,
  postCurrency,
  postRate,
} from "../../controllers/currency/admin-currency.controller.js";
import {
  createCurrencyBodySchema,
  createRateBodySchema,
  currencyCodeParamsSchema,
  currencyListResponseSchema,
  currencyResponseSchema,
  rateListResponseSchema,
  rateQuerySchema,
  rateResponseSchema,
  updateCurrencyBodySchema,
} from "../../models/currency/currency.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import { currencyListQuerySchema } from "../../models/currency/currency.schemas.js";

/**
 * Currencies + exchange rates (M29 T29.5), guarded by `settings:manage`.
 *
 * Adding a currency is rows only — no migration and no command to run
 * afterwards. There is intentionally **no delete**: a currency an old order is
 * denominated in must stay readable, so it is deactivated instead, and even that
 * is refused while a shop type or an order still depends on it (409, blockers
 * named). Rates are append-only, so an old conversion stays reproducible.
 *
 * The kernel's since M76 T76.2 (IDEA-76.4): mounted with commerce off, and the
 * refusals still name a disabled commerce's kept orders (`currencyUses`).
 */
export default function adminCurrencyRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("currencies.list", "currencies.list");
  const can_view = fastify.requirePermission("currencies.view", "currencies.view");
  const can_create = instanceWrite(fastify, "currencies.create", "currencies.create");
  const can_edit = instanceWrite(fastify, "currencies.edit", "currencies.edit");

  const tag = "admin-currencies";
  const sec = [{ cookieAuth: [] }];
  type Code = { code: string };

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: can_list,
      config: { listCounts: { active: { isActive: true }, inactive: { isActive: false } } },
      schema: {
        tags: [tag],
        summary: "List currencies (active and inactive, paginated)",
        operationId: "listCurrencies",
        security: sec,
        querystring: currencyListQuerySchema,
        response: { 200: currencyListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getCurrencies,
  );

  fastify.get<{ Params: Code }>(
    "/:code",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get one currency",
        operationId: "getCurrency",
        security: sec,
        params: currencyCodeParamsSchema,
        response: {
          200: currencyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    getCurrency,
  );

  fastify.post<{
    Body: { code: string; name: string; symbol: string; minorUnit?: number; isDefault?: boolean };
  }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Add a currency",
        operationId: "createCurrency",
        description:
          "Adding a currency is data only — no schema change and no command to run afterwards.",
        security: sec,
        body: createCurrencyBodySchema,
        response: {
          201: currencyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postCurrency,
  );

  fastify.patch<{ Params: Code; Body: Record<string, unknown> }>(
    "/:code",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a currency (including activate / deactivate)",
        operationId: "updateCurrency",
        description:
          "Deactivation is refused while a shop type or an order still depends on the " +
          "currency, and the minor unit is locked once money exists in it.",
        security: sec,
        params: currencyCodeParamsSchema,
        body: updateCurrencyBodySchema,
        response: {
          200: currencyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchCurrency,
  );

  fastify.get<{ Params: Code; Querystring: { to?: string } & PageRequest }>(
    "/:code/rates",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Exchange-rate history for a base currency (newest first)",
        operationId: "listCurrencyRates",
        security: sec,
        params: currencyCodeParamsSchema,
        querystring: rateQuerySchema,
        response: {
          200: rateListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    getRates,
  );

  fastify.post<{ Params: Code; Body: { toCode: string; rate: string; effectiveAt?: string } }>(
    "/:code/rates",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Record an exchange-rate observation",
        operationId: "recordCurrencyRate",
        description:
          "Append-only: a new rate is a new row with a later effective date, so what an " +
          "old order was converted at stays reproducible.",
        security: sec,
        params: currencyCodeParamsSchema,
        body: createRateBodySchema,
        response: {
          201: rateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    postRate,
  );
}
