import type { FastifyInstance } from "fastify";
import {
  getMyTaxProfile,
  putMyTaxProfile,
} from "../../controllers/commerce/customer-tax.controller.js";
import {
  customerTaxProfileResponseSchema,
  updateMyTaxProfileBodySchema,
} from "../../models/commerce/customer-tax.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The signed-in customer's own tax details (registered under `/me/tax-profile`).
 *
 * A business buyer supplies their VAT number here so a cross-border order can
 * be reverse-charged. What they cannot do is exempt themselves: `taxExempt` and
 * the certificate fields are absent from this route's schema and only an
 * `orders:manage` admin can set them.
 */
export default function taxProfileRoutes(fastify: FastifyInstance) {
  const secured = { cookieAuth: [] };

  fastify.get(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Read my tax details",
        operationId: "getMyTaxProfile",
        security: [secured],
        response: { 200: customerTaxProfileResponseSchema, 401: errorRef },
      },
    },
    getMyTaxProfile,
  );

  fastify.put<{ Body: Record<string, unknown> }>(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Set my business details and VAT number",
        operationId: "setMyTaxProfile",
        description:
          "The number is checked for format immediately (422 when it is malformed) and, when a " +
          "registry is configured, confirmed remotely. A number that cannot be confirmed is " +
          "kept and used, but the order is taxed normally rather than reverse-charged.",
        security: [secured],
        body: updateMyTaxProfileBodySchema,
        response: {
          200: customerTaxProfileResponseSchema,
          400: errorRef,
          401: errorRef,
          422: errorRef,
        },
      },
    },
    putMyTaxProfile,
  );
}
