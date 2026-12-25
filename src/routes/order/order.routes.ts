import type { FastifyInstance } from "fastify";
import {
  getMyOrderById,
  getMyOrderInvoice,
  getMyOrderCounts,
  getMyOrders,
  postCancelMyOrder,
  postOrderLookup,
  postWithdrawMyOrder,
  postReorderMyOrder,
  getMyOrderDocumentList,
  getMyOrderDocumentPdf,
  getMyOrderTrackerById,
} from "../../controllers/order/order.controller.js";
import {
  customerOrderListResponseSchema,
  myOrderCountsResponseSchema,
  myOrdersQuerySchema,
  customerOrderResponseSchema,
  invoiceResponseSchema,
  orderCancelBodySchema,
  orderIdParamsSchema,
  orderLookupBodySchema,
  orderLookupResponseSchema,
  orderTrackerResponseSchema,
  orderWithdrawBodySchema,
  orderWithdrawalResponseSchema,
  reorderResponseSchema,
  orderDocumentListResponseSchema,
  orderDocumentPdfParamsSchema,
  orderDocumentRenderPendingSchema,
} from "../../models/order/order.schemas.js";
import { errorRef, fileResponse } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import { requireFeature } from "../../plugins/require-feature.js";

/**
 * A signed-in customer's own orders. Every route is authenticated and scoped to
 * the caller; another user's order id is a 404 (never a cross-user read). The
 * DTO never exposes the Stripe PaymentIntent id — only the payment status.
 */
export function myOrderRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get<{ Querystring: PageRequest & { category?: string } }>(
    "/",
    {
      schema: {
        tags: ["orders"],
        summary: "List my orders (newest first)",
        operationId: "listMyOrders",
        description:
          "`category` narrows to orders whose state is in one of the workflow's groups, " +
          "comma-separated (`PENDING,PROCESSING`): a shop's own state is in the group it was " +
          "given. The rows and `total` narrow together. An unknown group is a 400.",
        security: [{ cookieAuth: [] }],
        querystring: myOrdersQuerySchema,
        response: { 200: customerOrderListResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getMyOrders,
  );

  fastify.get(
    "/counts",
    {
      schema: {
        tags: ["orders"],
        summary: "How many of my orders each state group holds",
        operationId: "countMyOrders",
        description:
          "One count per group (`PENDING`, `PROCESSING`, `COMPLETED`, `CANCELLED`, `REFUNDED`), " +
          "zero included, and `total`: what the list shows with no `category`. A draft an " +
          "operator is building is not counted, as the list does not show it.",
        security: [{ cookieAuth: [] }],
        response: { 200: myOrderCountsResponseSchema, 401: errorRef },
      },
    },
    getMyOrderCounts,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags: ["orders"],
        summary: "Get one of my orders",
        operationId: "getMyOrder",
        security: [{ cookieAuth: [] }],
        params: orderIdParamsSchema,
        response: { 200: customerOrderResponseSchema, 401: errorRef, 404: errorRef },
      },
    },
    getMyOrderById,
  );

  fastify.post<{ Params: { id: string }; Body: { confirm: boolean; reason?: string } }>(
    "/:id/cancel",
    {
      schema: {
        tags: ["orders"],
        summary: "Cancel one of my orders (guarded, pre-dispatch only)",
        operationId: "cancelMyOrder",
        security: [{ cookieAuth: [] }],
        params: orderIdParamsSchema,
        body: orderCancelBodySchema,
        response: {
          200: customerOrderResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    postCancelMyOrder,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/reorder",
    {
      onRequest: requireFeature("cart"),
      schema: {
        tags: ["orders"],
        summary: "Put one of my orders' lines in my basket again",
        operationId: "reorderMyOrder",
        description:
          "Each line goes through the checks `POST /cart/lines` makes, one at a time: added at " +
          "its quantity and today's price, or skipped with the key that add refuses it with " +
          "(`cart.piece_no_longer_available`, `cart.max_per_order`, …). The others still go in. A " +
          "line the basket holds already is skipped and left as it is. Not my order, or a " +
          "draft: 404. The `cart` feature off: 404.",
        security: [{ cookieAuth: [] }],
        params: orderIdParamsSchema,
        response: {
          200: reorderResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    postReorderMyOrder,
  );

  fastify.post<{ Params: { id: string }; Body: { reason?: string } }>(
    "/:id/withdraw",
    {
      schema: {
        tags: ["orders"],
        summary: "Request a 14-day right-of-withdrawal on a delivered order",
        operationId: "withdrawMyOrder",
        security: [{ cookieAuth: [] }],
        params: orderIdParamsSchema,
        body: orderWithdrawBodySchema,
        response: {
          200: orderWithdrawalResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postWithdrawMyOrder,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/tracker",
    {
      schema: {
        tags: ["orders"],
        summary: "What has happened to one of my orders, in order",
        operationId: "getMyOrderTracker",
        description:
          "A filtered projection of the same timeline an operator reads (M50 T50.8). The filter " +
          "is an ALLOW-LIST of event kinds, so an internal event added by a later milestone is " +
          "invisible here by default, and every label is rendered from the message catalogue " +
          "rather than from anything an operator typed. Oldest first.",
        security: [{ cookieAuth: [] }],
        params: orderIdParamsSchema,
        response: { 200: orderTrackerResponseSchema, 401: errorRef, 404: errorRef },
      },
    },
    getMyOrderTrackerById,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/documents",
    {
      schema: {
        tags: ["orders"],
        summary: "The fiscal documents issued for one of my orders",
        operationId: "listMyOrderDocuments",
        description:
          "Invoices and credit notes, in issue order, so a refund's credit note is visible " +
          "beside the invoice it corrects (M40 T40.3a).",
        security: [{ cookieAuth: [] }],
        params: orderIdParamsSchema,
        response: {
          200: orderDocumentListResponseSchema,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    getMyOrderDocumentList,
  );

  fastify.get<{ Params: { id: string; documentId: string } }>(
    "/:id/documents/:documentId/pdf",
    {
      // Each first download renders a page (queued CPU work); repeats are a
      // cached read. Enough for a customer plus a few 202 re-polls, and a
      // ceiling on render-triggering abuse.
      config: { rateLimit: { max: 30, timeWindow: "10 minutes" } },
      schema: {
        tags: ["orders"],
        summary: "Download one of my order's fiscal documents as a PDF",
        operationId: "downloadMyOrderDocumentPdf",
        description:
          "The branded page for an invoice or credit note (M62a T62.5). Rendered in the " +
          "background in the requester's language and the instance's calendar; answers with the " +
          "file when it is ready in time, otherwise 202 with the state to retry on. A document " +
          "id from another customer's order is refused without disclosing whether it exists.",
        security: [{ cookieAuth: [] }],
        params: orderDocumentPdfParamsSchema,
        response: {
          200: fileResponse("application/pdf", "The document, as a PDF attachment."),
          202: orderDocumentRenderPendingSchema,
          401: errorRef,
          404: errorRef,
          429: errorRef,
        },
      },
    },
    getMyOrderDocumentPdf,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/invoice",
    {
      schema: {
        tags: ["orders"],
        summary: "Get the invoice data for one of my paid orders",
        operationId: "getMyOrderInvoice",
        security: [{ cookieAuth: [] }],
        params: orderIdParamsSchema,
        response: {
          200: invoiceResponseSchema,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    getMyOrderInvoice,
  );
}

/**
 * Guest order visibility: look an order up by its number and the matching email,
 * or the phone on its delivery address. POST (never PII in a URL/query) and
 * rate-limited to blunt enumeration: one budget per address for both, and one
 * of failed tries per phone and per email (`guest-lookup-budget.ts`).
 */
export function orderLookupRoutes(fastify: FastifyInstance) {
  fastify.post<{ Body: { orderNumber: string; email?: string; phone?: string } }>(
    "/lookup",
    {
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
      schema: {
        tags: ["orders"],
        summary: "Look up an order's status by number and email or phone (guest)",
        description:
          "Ten tries per address per ten minutes (429 past it). Beside that, each phone and " +
          "each email has ten failed tries per hour, from any address: past them every try " +
          "with that phone or email, the right pair included, is the same 404 as a miss, " +
          "until the hour ends. A right pair costs nothing. A person whose phone is being " +
          "tried can still look the order up by its email, which has a budget of its own.",
        operationId: "lookupOrder",
        body: orderLookupBodySchema,
        response: { 200: orderLookupResponseSchema, 400: errorRef, 404: errorRef, 429: errorRef },
      },
    },
    postOrderLookup,
  );
}
