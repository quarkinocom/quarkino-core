import type { FastifyInstance } from "fastify";
import {
  getRefundAttemptQueue,
  postResolveRefundAttempt,
  type RefundAttemptQueueQuery,
  type ResolveRefundAttemptBody,
} from "../../controllers/order/admin-refund-attempt.controller.js";
import {
  refundAttemptIdParamsSchema,
  refundAttemptQueueQuerySchema,
  refundAttemptQueueResponseSchema,
  refundAttemptResponseSchema,
  resolveRefundAttemptBodySchema,
} from "../../models/order/refund-attempt.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The refund-attempt desk (M68 T68.2, #678).
 *
 * ## Its own resource, not two more verbs on `/admin/orders/:id`
 *
 * A stuck attempt is worked from a QUEUE that spans orders — an operator
 * reconciling against a provider's statement has a list of unexplained refunds,
 * not one order they already suspect. Hanging it off an order would mean
 * knowing the answer before asking the question.
 *
 * ## Two different gates, deliberately
 *
 * Reading the queue is `orders.list` — the ordinary right to see what is
 * happening to orders. RESOLVING is `orders.refund_resolve.create`, which
 * `orders:manage` does not cover: settling an attempt as FAILED makes the money
 * refundable again on a human's word about what a statement said, and the
 * person who issued the refund should not also be the person whose word settles
 * where it went (#678 AC 5, on the `orders.reopen` precedent).
 *
 * Neither endpoint is metered. Metering asks whether a call spends money or a
 * provider quota; recording an operator's decision about a refund that already
 * happened — or did not — reaches no gateway and spends nothing.
 */
export default function adminRefundAttemptRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const read = fastify.requirePermission("orders.list", "GET /admin/refund-attempts");
  const resolve = fastify.requirePermission(
    "orders.refund_resolve.create",
    "POST /admin/refund-attempts/:id/resolve",
  );

  const sec = [{ cookieAuth: [] }];
  const tag = "admin-refund-attempts";

  fastify.get<{ Querystring: RefundAttemptQueueQuery }>(
    "/",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "Refund attempts that need a decision",
        operationId: "listRefundAttempts",
        description:
          "Every attempt the gateway never answered: ERROR always, and PENDING once it is older " +
          "than `stalePendingMinutes`. PENDING is EXCLUDED when that is omitted rather than " +
          "included wholesale — a refund claimed seconds ago is a call still in flight, and " +
          "offering it for resolution invites an operator to settle something about to answer " +
          "for itself. Oldest first: what has been sitting longest is what is at risk.",
        security: sec,
        querystring: refundAttemptQueueQuerySchema,
        response: {
          200: refundAttemptQueueResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getRefundAttemptQueue,
  );

  fastify.post<{ Params: { id: string }; Body: ResolveRefundAttemptBody }>(
    "/:id/resolve",
    {
      onRequest: resolve,
      schema: {
        tags: [tag],
        summary: "Record what became of a refund nobody heard back about",
        operationId: "resolveRefundAttempt",
        description:
          "NOT a release button. An operator reconciles against the provider's statement and " +
          "records what they found: SUCCEEDED leaves the claim standing, FAILED gives it back " +
          "and makes the amount refundable again. The evidence note is required. The row keeps " +
          "`answeredAt` null and stamps `resolvedAt` instead, so a human decision can never be " +
          "read as the gateway's own answer. An attempt already SUCCEEDED or FAILED is refused: " +
          "this is an escape hatch for the indeterminate case, not a way to rewrite history.",
        security: sec,
        params: refundAttemptIdParamsSchema,
        body: resolveRefundAttemptBodySchema,
        response: {
          200: refundAttemptResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postResolveRefundAttempt,
  );
}
