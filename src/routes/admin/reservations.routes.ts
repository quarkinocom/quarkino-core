import { namePlaces } from "../../plugins/place-names.js";
import { IF_MATCH_REQUIRED } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import {
  getAdminHolds,
  postAdminConvertHold,
  postAdminExtendHold,
  postAdminReleaseHold,
} from "../../controllers/cart/admin-reservation.controller.js";
import {
  holdActionResponseSchema,
  holdConvertBodySchema,
  holdExtendBodySchema,
  holdIdParamsSchema,
  holdListQuerySchema,
  holdListResponseSchema,
  holdReleaseBodySchema,
} from "../../models/cart/hold.schemas.js";
import { draftOrderResponseSchema } from "../../models/order/order.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { HoldListQuery } from "../../services/cart/reservation-admin.service.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * The operator's view of what is being held (M39 T39.4a).
 *
 * A hold is a sales conversation, and until this route there was no way to see
 * one: `Reservation` has been first-class since M5 and had no admin surface at
 * all. Behind the order desk's own capability rather than `orders:manage` —
 * knowing who is holding what is desk knowledge, not fulfilment knowledge.
 */
export default function adminReservationRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  fastify.addHook("preSerialization", namePlaces);

  const list = fastify.requirePermission("order_desk.list", "GET /admin/reservations");
  const act = fastify.requirePermission("order_desk.edit", "POST /admin/reservations/:id/extend");

  fastify.get<{ Querystring: HoldListQuery & PageRequest }>(
    "/",
    {
      onRequest: list,
      schema: {
        tags: ["admin-reservations"],
        summary: "List the pieces currently being held",
        operationId: "listReservations",
        description:
          "Filterable by status and sortable by expiry in both directions, on the " +
          "`(status, expiresAt)` index the reservation table has carried since M5. The holder is " +
          "named by WHO they are — a customer, a guest, or the draft an operator is building — " +
          "and never by the guest cart token, which is a bearer credential for that cart.",
        security: [{ cookieAuth: [] }],
        querystring: holdListQuerySchema,
        response: { 200: holdListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getAdminHolds,
  );

  fastify.post<{ Params: { id: string }; Body: { hours: number; reason: string } }>(
    "/:id/extend",
    {
      onRequest: [fastify.authenticateAdmin, act],
      // A repeat after a lost answer was applied twice (#132).
      config: { idempotency: { required: false } },
      schema: {
        tags: ["admin-reservations"],
        summary: "Keep a piece off the shelf for longer",
        operationId: "extendReservation",
        description:
          "The piece stays held THROUGHOUT — the row is updated, never released and re-taken, so " +
          "there is no window in which somebody else could buy it. Bounded per extension and, " +
          "more importantly, by TOTAL LIFETIME: an indefinitely extendable hold on a one-of-one " +
          "piece blocks every other customer, which is a fairness problem before it is a " +
          "technical one. Beyond either bound the pricing capability is required and the " +
          "override is recorded. An already-expired hold is refused rather than resurrected.",
        security: [{ cookieAuth: [] }],
        params: holdIdParamsSchema,
        body: holdExtendBodySchema,
        response: {
          200: holdActionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postAdminExtendHold,
  );

  fastify.post<{ Params: { id: string }; Body: { reason: string } }>(
    "/:id/release",
    {
      onRequest: act,
      schema: {
        tags: ["admin-reservations"],
        summary: "Let a held piece go, now",
        operationId: "releaseReservation",
        description:
          "Through the same guarded availability update every other release uses, so the piece " +
          "is back in stock immediately and a movement is recorded. A second implementation of " +
          "that state machine is what M38 spent a milestone removing.",
        security: [{ cookieAuth: [] }],
        params: holdIdParamsSchema,
        body: holdReleaseBodySchema,
        response: {
          200: holdActionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postAdminReleaseHold,
  );

  fastify.post<{ Params: { id: string }; Body: { orderId: string } }>(
    "/:id/convert",
    {
      onRequest: [fastify.authenticateAdmin, act],
      // A repeat after a lost answer was applied twice (#132).
      config: { idempotency: { required: false } },
      schema: {
        tags: ["admin-reservations"],
        summary: "Move a held piece onto a draft order",
        operationId: "convertReservation",
        "x-if-match": IF_MATCH_REQUIRED,
        description:
          "The piece goes from held-by-cart to held-by-draft without ever becoming available in " +
          "between. The hold row is MOVED rather than released and re-taken: the obvious " +
          "implementation puts the unit back to `in_stock` for the length of a transaction, and " +
          "a concurrent buyer racing that window takes the piece the operator was holding for " +
          "somebody on the phone. The price is resolved at conversion time by the normal " +
          "pipeline, not carried from the cart. A hold that another draft or an unpaid order " +
          "keeps is 409 `order_desk.hold_belongs_to_order`, naming the piece and the order.",
        security: [{ cookieAuth: [] }],
        params: holdIdParamsSchema,
        body: holdConvertBodySchema,
        response: {
          200: draftOrderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    postAdminConvertHold,
  );
}
