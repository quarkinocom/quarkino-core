import type { FastifyInstance } from "fastify";
import { getOffers } from "../../controllers/shipping/shipping.controller.js";
import { offersQuerySchema, offersResponseSchema } from "../../models/shipping/shipping.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Public shipping offers for a destination — the storefront reads this at
 * checkout. Tokenless; a short shared cache (rates change rarely).
 */
export default function shippingRoutes(fastify: FastifyInstance) {
  fastify.get<{ Querystring: { country: string } }>(
    "/offers",
    {
      schema: {
        tags: ["shipping"],
        summary: "Resolve shipping offers for a destination country",
        operationId: "listShippingOffers",
        description:
          "Returns up to 3 home-delivery offers (free in the EU, admin rate outside EU/UK) plus " +
          "Private Pickup (always, price 0). An unmodelled country returns pickup only.",
        querystring: offersQuerySchema,
        response: { 200: offersResponseSchema, 400: errorRef },
      },
    },
    getOffers,
  );
}
