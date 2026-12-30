import type { FastifyInstance } from "fastify";
import {
  getSaleRules,
  postSaleRulesPreview,
  putSaleRules,
} from "../../controllers/commerce/admin-sale-rules.controller.js";
import {
  contentTypeKeyParamsSchema,
  saleRulesBodySchema,
  saleRulesPreviewResponseSchema,
  saleRulesResponseSchema,
} from "../../models/commerce/sale-rules.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Sale rules for one content type (M29 T29.4) — the self-describing form the
 * admin renders, its write, and a dry-run preview.
 *
 * There is deliberately NO blanket capability guard: each panel carries its
 * own, so the response contains only the panels this admin may see and a write
 * into any other is a 403. A single route-level capability would either lock a
 * fulfillment admin out of the shipping rules or hand a support admin the tax
 * rates — the registry already knows the right answer per panel.
 */
export default function adminSaleRulesRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const tag = "admin-sale-rules";
  const sec = [{ cookieAuth: [] }];
  type Params = { key: string };
  type Body = { enabled?: boolean; values?: Record<string, unknown>; updatedAt?: string };

  fastify.get<{ Params: Params }>(
    "/:key/sale-rules",
    {
      schema: {
        tags: [tag],
        summary: "Get a content type's sale-rule form and current values",
        operationId: "getContentTypeSaleRules",
        description:
          "Returns the panels this admin may see (feature- and capability-filtered), each " +
          "field's constraints and localized labels, the resolved values, and where each " +
          "value came from (type rule / legacy setting / default).",
        security: sec,
        params: contentTypeKeyParamsSchema,
        response: { 200: saleRulesResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getSaleRules,
  );

  fastify.put<{ Params: Params; Body: Body }>(
    "/:key/sale-rules",
    {
      schema: {
        tags: [tag],
        summary: "Update a content type's sale rules (partial)",
        operationId: "setContentTypeSaleRules",
        "x-instance-only": "all_orgs",
        description:
          "Only the submitted keys change; every other rule and config block survives. " +
          "Pass the `updatedAt` you read to be protected against overwriting a newer save.",
        security: sec,
        params: contentTypeKeyParamsSchema,
        body: saleRulesBodySchema,
        response: {
          200: saleRulesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    putSaleRules,
  );

  fastify.post<{ Params: Params; Body: Body }>(
    "/:key/sale-rules/preview",
    {
      schema: {
        tags: [tag],
        summary: "Preview a sale-rule change without saving it",
        operationId: "previewContentTypeSaleRules",
        description:
          "Applies the candidate values in memory and returns the before/after rule set " +
          "plus the changed keys. Validated exactly like a real write, so a preview can " +
          "never suggest a change the save would reject: `enabled` included, which is one of " +
          "`changes` and is 403 without `settings:manage`. Writes nothing.",
        security: sec,
        params: contentTypeKeyParamsSchema,
        body: saleRulesBodySchema,
        response: {
          200: saleRulesPreviewResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    postSaleRulesPreview,
  );
}
