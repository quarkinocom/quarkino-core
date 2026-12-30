import type { FastifyInstance } from "fastify";
import {
  getAdminTransactions,
  getTransactionReceipt,
  postConfirmTransaction,
  postRejectTransaction,
  requireQueueAccess,
} from "../../controllers/payments/offline-payment.controller.js";
import {
  adminTransactionListQuerySchema,
  adminTransactionListResponseSchema,
  rejectTransactionBodySchema,
  transactionIdParamsSchema,
  transactionSettleResponseSchema,
} from "../../models/payments/offline-payment.schemas.js";
import type { AdminTransactionListQuery } from "../../services/payments/payment-transaction-admin.service.js";
import { ANY_MEDIA, errorRef, fileResponse } from "../../models/common.schemas.js";

/**
 * The operator's payments queue (M29 T29.25; the payments module's since M81
 * T81.8): the ledger, confirming or refusing a receipt, and reading one.
 *
 * Its guard is `payments:review`, or the permission of a payable kind that has
 * a desk of its own: an order's payment is settled by a holder of
 * `orders.create`, because settling it moves an order, and listed by a holder
 * of `orders.list`, as both were while the queue was the shop's. Which payment
 * an operator may act on is decided per payment, by its kind
 * (`payment-settlement.service.ts`), so a holder of one right is refused the
 * other's payments with a 403. Distinct from configuring the payment methods
 * themselves (`settings:manage`).
 */
export default function adminPaymentTransactionRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  // Declared, so the boot knows somebody here can hold them (`assertGuardsReachable`):
  // in an instance without a shop they are the only way into the queue. The
  // hooks below ask them, or a kind's own permission, per request.
  fastify.requirePermission("payments.list", "GET /admin/payments/transactions");
  fastify.requirePermission("payments.process", "POST /admin/payments/transactions/:id/*");
  const can_list = requireQueueAccess("read");
  const can_create = requireQueueAccess("act");

  const secured = { cookieAuth: [] };
  const tags = ["admin-payments"];

  fastify.get<{ Querystring: AdminTransactionListQuery }>(
    "/transactions",
    {
      onRequest: can_list,
      config: {
        listCounts: {
          flagged: { attention: "flagged" },
          claimed: { status: "CLAIMED" },
          pending: { status: "PENDING" },
        },
      },
      schema: {
        tags,
        summary: "The transactions grid — filtered, paginated payment ledger",
        operationId: "listPaymentTransactions",
        description:
          "Every payment attempt, newest first. Filters: trackingCode, providerKey, status, " +
          "kind (the payable kind; `relatedType` is its older name), orderId (one order's payments) or relatedId (one payable's, with `kind`), opsFlag, amount range " +
          "(amountMin/amountMax), date range (createdFrom/createdTo). Read-only; carries no " +
          "credentials. Readable by a holder of `payments:review` or of a kind's own queue " +
          "permission (`orders.list`); a holder of `payments:review` alone is not shown the " +
          "payments of a kind with a desk of its own.",
        security: [secured],
        querystring: adminTransactionListQuerySchema,
        response: {
          200: adminTransactionListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminTransactions,
  );

  fastify.post<{ Params: { id: string } }>(
    "/transactions/:id/confirm",
    {
      onRequest: can_create,
      schema: {
        tags,
        summary: "Confirm an offline payment (CLAIMED → CONFIRMED)",
        operationId: "confirmPaymentTransaction",
        description:
          "Confirms a submitted offline receipt; what it paid for is told in the same " +
          "transaction (an order moves to paid through the same workflow the Stripe webhook " +
          "uses, a top-up is credited). Idempotent — confirming twice settles once. A terminal " +
          "(failed/cancelled) attempt → 409, and so is an outgoing one " +
          "(`payment.outgoing_not_confirmable`) and an open online one its gateway has not " +
          "confirmed (`payment.gateway_not_confirmed`); unknown → 404. For an attempt the " +
          "re-check closed with no answer (`opsFlag: payments.recheck_unresolved`) it asks the " +
          "gateway once more: paid settles it, not paid is that 409 and takes the mark off, still " +
          "no answer is 502 and changes nothing. An order's payment needs " +
          "`orders.create`, any other `payments:review`: the other's is 403.",
        security: [secured],
        params: transactionIdParamsSchema,
        response: {
          200: transactionSettleResponseSchema,
          404: errorRef,
          409: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
          502: errorRef,
        },
      },
    },
    postConfirmTransaction,
  );

  fastify.post<{ Params: { id: string }; Body: { reason?: string | null } }>(
    "/transactions/:id/reject",
    {
      onRequest: can_create,
      schema: {
        tags,
        summary: "Reject an offline payment (→ FAILED)",
        operationId: "rejectPaymentTransaction",
        description:
          "Rejects a submitted offline receipt; what it was for is told (an order still " +
          "awaiting money goes back to payable). On an attempt marked " +
          "`payments.recheck_unresolved` it only takes the mark off. Idempotent. A terminal attempt → 409; unknown " +
          "→ 404. For a payment that is not an order's the `reason` is required, 1 to 300 " +
          "characters, and the payer is told it: without one → 422. An order's payment needs " +
          "`orders.create`, any other `payments:review`: the other's is 403.",
        security: [secured],
        params: transactionIdParamsSchema,
        body: rejectTransactionBodySchema,
        response: {
          200: transactionSettleResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    postRejectTransaction,
  );

  fastify.get<{ Params: { id: string } }>(
    "/transactions/:id/receipt",
    {
      onRequest: can_create,
      schema: {
        tags,
        summary: "Read the receipt a payer sent for a payment",
        operationId: "readPaymentTransactionReceipt",
        description:
          "The uploaded receipt, as a download. It is a private asset and this is the only " +
          "door to it: the operator must be able to review THIS payment (`payments:review`, " +
          "or `orders.create` for an order's). A payment with no uploaded receipt, and one " +
          "whose file did not pass the scan, is 404. Audited; when that record cannot be written, " +
          "503 and none of the file.",
        security: [secured],
        params: transactionIdParamsSchema,
        response: {
          200: fileResponse(ANY_MEDIA, "The receipt, as an attachment under its own type."),
          401: errorRef,
          403: errorRef,
          404: errorRef,
          503: errorRef,
        },
      },
    },
    getTransactionReceipt,
  );
}
