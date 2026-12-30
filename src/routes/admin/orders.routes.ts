import { namePlaces } from "../../plugins/place-names.js";
import type { ReturnPaymentInput } from "../../services/order/order-payment-return.service.js";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import type { FastifyInstance } from "fastify";
import {
  getAdminDeliveries,
  getAdminOrderById,
  getAdminOrders,
  patchAdminOrderStatus,
  deleteAdminDraftOrderAdjustment,
  deleteAdminDraftOrderCoupon,
  deleteAdminDraftOrderLine,
  getAdminDeskCustomerAddresses,
  getAdminDeskCustomers,
  getAdminDeskPieces,
  getAdminDraftOrder,
  getAdminDraftOrderShippingOptions,
  postAdminAbandonDraftOrder,
  postAdminDraftOrder,
  deleteAdminOrderLine,
  deleteAdminPaymentLink,
  getAdminOrderEditPolicy,
  getAdminPaymentLinks,
  postAdminDeskCustomer,
  postAdminOrderLine,
  postAdminPaymentLink,
  postAdminRecordPayment,
  postAdminExcessRefund,
  postAdminReturnPayment,
  postAdminDraftOrderCoupon,
  postAdminFinaliseDraftOrder,
  postAdminDraftOrderFreeLine,
  postAdminDraftOrderLine,
  putAdminDraftOrderAddress,
  putAdminDraftOrderAdjustment,
  putAdminDraftOrderLineOverride,
  putAdminDraftOrderPriceLock,
  putAdminDraftOrderProvenance,
  putAdminDraftOrderSuppression,
  putAdminOrderAddress,
  putAdminDraftOrderShipping,
  getAdminOrderReopens,
  postAdminOrderClose,
  postAdminOrderHandover,
  postAdminOrderCouponRelease,
  postAdminOrderRefund,
  postAdminOrderReopen,
} from "../../controllers/order/admin-order.controller.js";
import {
  draftOrderAbandonBodySchema,
  draftOrderCreateBodySchema,
  correctOrderAddressBodySchema,
  draftOrderAddressBodySchema,
  draftOrderResponseSchema,
  draftOrderCouponBodySchema,
  draftOrderCouponParamsSchema,
  draftOrderFinaliseBodySchema,
  draftMutationHeadersSchema,
  draftOrderAdjustmentBodySchema,
  draftOrderFreeLineBodySchema,
  draftOrderOverrideBodySchema,
  draftOrderPriceLockBodySchema,
  draftOrderProvenanceBodySchema,
  orderPaymentRecordBodySchema,
  orderExcessRefundResponseSchema,
  orderPaymentReturnBodySchema,
  orderEditLineBodySchema,
  orderEditPolicyResponseSchema,
  couponReleaseBodySchema,
  couponReleaseResponseSchema,
  orderReopenBodySchema,
  orderReopenListQuerySchema,
  orderReopenListResponseSchema,
  orderEditResponseSchema,
  orderLineParamsSchema,
  orderPaymentRecordResponseSchema,
  paymentLinkListResponseSchema,
  paymentLinkMintBodySchema,
  paymentLinkMintResponseSchema,
  paymentLinkParamsSchema,
  draftOrderSuppressionBodySchema,
  draftOrderLineBodySchema,
  draftOrderShippingBodySchema,
  draftOrderLineParamsSchema,
  deskAddressListResponseSchema,
  deskCustomerLookupResponseSchema,
  deskCustomerCreateBodySchema,
  deskCustomerCreateResponseSchema,
  deskCustomerParamsSchema,
  deskLookupQuerySchema,
  deskPieceLookupResponseSchema,
  orderAdminListQuerySchema,
  deliveryListQuerySchema,
  deliveryListResponseSchema,
  orderAdminListResponseSchema,
  adminOrderDetailResponseSchema,
  adminOrderResponseSchema,
  orderHandoverBodySchema,
  orderIdParamsSchema,
  orderResponseSchema,
  orderStatusUpdateBodySchema,
} from "../../models/order/order.schemas.js";
import type {
  DraftLineInput,
  FreeLineInput,
  OrderAdjustmentInput,
  DraftShippingInput,
  FinaliseDraftInput,
} from "../../services/order/order-desk.service.js";
import type { AddressSnapshot } from "../../services/order/order-composition.js";
import type {
  DeskCustomerInput,
  DraftProvenanceInput,
  RecordHandoverInput,
} from "../../services/order/order-desk.service.js";
import type { RecordPaymentInput } from "../../services/order/order-payment-record.service.js";
import type { EditOrderLineInput } from "../../services/order/order-edit.service.js";
import { errorRef } from "../../models/common.schemas.js";
import { draftShippingOptionsResponseSchema } from "../../models/shipping/shipping.schemas.js";
import type { AdminOrderListQuery } from "../../services/order/order-admin.service.js";

/**
 * Back-office order management (T6.8): list/filter, detail, advancing an order
 * through the workflow (each move fires the customer email), and refunds. Every
 * route is admin-guarded and every mutation is audited.
 *
 * The progression is DATA, not four hardcoded stages — M29 T29.13 made the
 * states and transitions rows an owner can edit, and this comment said
 * otherwise for long enough that M50 T50.8 had to go looking for what else
 * still believed it.
 */
export default function adminOrderRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  fastify.addHook("preSerialization", namePlaces);

  // Per-route permissions rather than one coarse `orders:manage` on the group
  // (M33 T33.2c). The distinction that earns it: reading an order and REFUNDING
  // one are the same grant under the old model, and a support desk that can see
  // an order should not thereby be able to move money.
  const list = fastify.requirePermission("orders.list", "GET /admin/orders");
  const view = fastify.requirePermission("orders.view", "GET /admin/orders/:id");
  const edit = fastify.requirePermission("orders.edit", "PATCH /admin/orders/:id");
  const process = fastify.requirePermission("orders.process", "POST /admin/orders/:id/refund");
  // Reopening is its OWN grant (#278 AC 4). Closing is `process` — the ordinary
  // end of the job, done by whoever advances and refunds orders. REVERSING a
  // closure restates a period that has already been reported on, and that is a
  // supervisor's call: `fulfillment` holds `orders:manage` and deliberately not
  // this.
  // Handing a redemption back reaches into a settled order and raises what the
  // customer owes. `coupons:manage` — who edits the code list — deliberately
  // does not cover it (#284 AC 6).
  const couponRelease = fastify.requirePermission(
    "coupons.release.create",
    "POST /admin/orders/:id/coupons/:code/release",
  );
  const reopen = fastify.requirePermission("orders.reopen.create", "POST /admin/orders/:id/reopen");
  // The DESK is its own resource (M39): reading and fulfilling orders a
  // customer placed is one right; composing one for a customer on the phone,
  // at a price nobody has published, is another.
  const deskCreate = fastify.requirePermission("order_desk.create", "POST /admin/orders/drafts");
  const deskView = fastify.requirePermission("order_desk.view", "GET /admin/orders/drafts/:id");
  // Finalising is `process`, not `edit`: building an order and COMMITTING one
  // are different acts, and only the second is irreversible.
  // Recording money is its OWN capability and is not granted by the role that
  // builds drafts (M39 D39.5): the person who composes an order must not also
  // be the person whose word marks it paid.
  const deskPay = fastify.requirePermission(
    "order_desk.payments.create",
    "POST /admin/orders/:id/payments",
  );
  const deskProcess = fastify.requirePermission(
    "order_desk.process",
    "POST /admin/orders/drafts/:id/finalise",
  );
  const deskEdit = fastify.requirePermission(
    "order_desk.edit",
    "POST /admin/orders/drafts/:id/abandon",
  );

  const tag = "admin-orders";
  const sec = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: AdminOrderListQuery }>(
    "/",
    {
      onRequest: list,
      // #560 — naming a colleague other than yourself in `?createdBy=` needs the
      // supervisory permission. A preHandler, so it reads the validated query
      // rather than the raw one. `?ownerId=` is the CUSTOMER here (F-517), and
      // "everything this customer bought" is the ordinary support question:
      // whoever may list orders may ask it, and the scope still decides which
      // of that customer's orders they see.
      preHandler: fastify.requireSupervisionToNameAnother("GET /admin/orders", {
        freeToNameOthers: ["ownerId"],
      }),
      config: { listCounts: { needsWork: { needsWork: true }, drafts: { status: "draft" } } },
      schema: {
        tags: [tag],
        summary:
          "List orders — filter by status, date range, operator or customer; sort by any declared field",
        operationId: "listOrders",
        security: sec,
        querystring: orderAdminListQuerySchema,
        response: {
          200: orderAdminListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminOrders,
  );

  fastify.get<{
    Querystring: { from: string; to: string; methodId?: string; page?: number; pageSize?: number };
  }>(
    "/deliveries",
    {
      onRequest: list,
      schema: {
        tags: [tag],
        summary: "The deliveries booked in a range of days",
        operationId: "listOrderDeliveries",
        description:
          "The delivery seats orders hold from one day to another, by day and hour, with the " +
          "order that holds each. By the seat and not by the method's calendar: a day since " +
          "closed still shows whoever is waiting. A cancelled order's seat is not listed.",
        security: sec,
        querystring: deliveryListQuerySchema,
        response: {
          200: deliveryListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    getAdminDeliveries,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: view,
      schema: {
        tags: [tag],
        summary: "Get an order (lines, money, events)",
        operationId: "getOrder",
        description:
          "The only order read that carries `handedOverTo` — who physically received the goods. " +
          "The customer's own read of the same order carries `handedOverAt` and not the name.",
        security: sec,
        params: orderIdParamsSchema,
        response: {
          200: withLabelsOnDetail(adminOrderDetailResponseSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAdminOrderById,
  );

  fastify.patch<{
    Params: { id: string };
    Body: {
      status: string;
      trackingCode?: string | null;
      estimatedDeliveryAt?: string | null;
      note?: string | null;
      reason?: string | null;
      cancellationReasonKey?: string;
      expectedState?: string;
    };
  }>(
    "/:id/status",
    {
      onRequest: [fastify.authenticateAdmin, edit],
      // A repeat after a lost answer is the first answer again (#172).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Move an order to another state in the configured workflow",
        operationId: "updateOrderStatus",
        description:
          "The valid moves come from `order_transitions` (M29 T29.13). An illegal move is a 409 " +
          "naming the states this order can actually reach; a guard refusal is a 422 with its reason.",
        security: sec,
        params: orderIdParamsSchema,
        body: orderStatusUpdateBodySchema,
        response: {
          200: orderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          502: errorRef,
          503: errorRef,
        },
      },
    },
    patchAdminOrderStatus,
  );

  fastify.post<{
    Body: { userId?: string | null; email?: string | null; lines: DraftLineInput[] };
  }>(
    "/drafts",
    {
      onRequest: [fastify.authenticateAdmin, deskCreate],
      // A repeat after a lost answer was applied twice (#132).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Open a draft order at the desk",
        operationId: "createOrderDraft",
        description:
          "Prices the lines through the SAME pipeline the storefront uses and holds every " +
          "stock-bearing piece, all or nothing: a piece taken a moment ago rolls the whole draft " +
          "back rather than leaving half a basket held. The draft is invisible to the customer " +
          "and expires on its own if nobody finalises it (M39 T39.1b).",
        security: sec,
        body: draftOrderCreateBodySchema,
        response: {
          201: orderResponseSchema,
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
    postAdminDraftOrder,
  );

  // The three lookups are their own sub-path so a static segment can never be
  // mistaken for a draft id, and so the desk's whole surface stays under one
  // prefix for the bundle map.
  //
  // Rate-limited per caller, and the customer one especially: an unbounded
  // search behind a broad capability is the quiet way a customer database walks
  // out of a building.
  fastify.get<{ Querystring: { q: string } }>(
    "/drafts/lookup/pieces",
    {
      onRequest: deskView,
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        tags: [tag],
        summary: "Find a piece to sell, by reference or title",
        operationId: "lookupDeskPieces",
        description:
          "Reports availability and, when somebody is already holding it, until when. A piece " +
          "that cannot be sold comes back MARKED rather than hidden — hiding it answers the " +
          "operator's question with silence. An unpublished entry is returned only to a holder " +
          "of `order_desk.unpublished.create` (M39 D39.3).",
        security: sec,
        querystring: deskLookupQuerySchema,
        response: {
          200: deskPieceLookupResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    getAdminDeskPieces,
  );

  fastify.get<{ Querystring: { q: string } }>(
    "/drafts/lookup/customers",
    {
      onRequest: deskView,
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: {
        tags: [tag],
        summary: "Find a customer, by email, name or phone",
        operationId: "lookupDeskCustomers",
        description:
          "Returns a bounded page of SUMMARIES — no address, no locale, no status, nothing an " +
          "operator does not need to tell two people apart. Every search is audited with the " +
          "actor and the query.",
        security: sec,
        querystring: deskLookupQuerySchema,
        response: {
          200: deskCustomerLookupResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    getAdminDeskCustomers,
  );

  fastify.post<{ Body: DeskCustomerInput }>(
    "/drafts/customers",
    {
      onRequest: deskCreate,
      schema: {
        tags: [tag],
        summary: "Create a customer from the desk",
        operationId: "createDeskCustomer",
        description:
          "Through the SAME service the users screen uses, and no other — a second " +
          "user-creation path is how an instance ends up with two kinds of person. No password " +
          "is set, no session is issued, and nothing resembling a token comes back. A duplicate " +
          "email or phone is refused rather than minting a second account. A phone is kept unproved " +
          "until its owner signs in with a code sent to it. Business " +
          "tax facts go through the existing tax-profile service, which format-checks the VAT id " +
          "and confirms it remotely where a provider is installed — reverse charge then applies " +
          "only if THAT said so. `tax` is for an operator who speaks for the instance: with it, " +
          "anyone else is 403 `user.instance_only`.",
        security: sec,
        body: deskCustomerCreateBodySchema,
        response: {
          201: deskCustomerCreateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postAdminDeskCustomer,
  );

  fastify.get<{ Params: { userId: string } }>(
    "/drafts/lookup/customers/:userId/addresses",
    {
      onRequest: deskView,
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        tags: [tag],
        summary: "One customer's saved addresses",
        operationId: "listDeskCustomerAddresses",
        description:
          "Scoped to that customer. A customer with no addresses and one who does not exist are " +
          "deliberately indistinguishable, so this is not a way to ask whether an account exists.",
        security: sec,
        params: deskCustomerParamsSchema,
        response: {
          200: deskAddressListResponseSchema,
          401: errorRef,
          403: errorRef,
          429: errorRef,
        },
      },
    },
    getAdminDeskCustomerAddresses,
  );

  fastify.get<{ Params: { id: string } }>(
    "/drafts/:id",
    {
      onRequest: deskView,
      schema: {
        tags: [tag],
        summary: "Read a draft order, re-priced",
        operationId: "getOrderDraft",
        description:
          "Every read re-runs the composition pipeline over the draft's whole input and rewrites " +
          "the order's money and every line's together, so an operator can never be looking at a " +
          "draft whose lines do not sum to its total (M39 T39.1c).",
        security: sec,
        params: orderIdParamsSchema,
        response: {
          200: draftOrderResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    getAdminDraftOrder,
  );

  fastify.post<{ Params: { id: string }; Body: DraftLineInput }>(
    "/drafts/:id/lines",
    {
      onRequest: [fastify.authenticateAdmin, deskEdit],
      // A repeat after a lost answer was applied twice (#132).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Put one more piece on a draft",
        operationId: "addOrderDraftLine",
        description:
          "The hold comes first and the recomputation second: a piece somebody else took a " +
          "moment ago leaves the draft byte-identical to before the call.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderLineBodySchema,
        response: {
          201: draftOrderResponseSchema,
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
    postAdminDraftOrderLine,
  );

  fastify.post<{ Params: { id: string }; Body: FreeLineInput }>(
    "/drafts/:id/free-lines",
    {
      onRequest: [fastify.authenticateAdmin, deskEdit],
      // A repeat after a lost answer was applied twice (#132).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Put a line on a draft that came from nobody's catalogue",
        operationId: "addOrderDraftFreeLine",
        description:
          "A bespoke commission, a restoration, a surcharge. A different ORIGIN, not a different " +
          "calculation: it flows through the same money computation, the same invoice and the " +
          "same tax report as a catalogue line of the same kind, and it never touches stock. " +
          "`kind`, `taxClassKey` and `reason` are all mandatory with no default — the class is " +
          "validated to exist AND to have a rate where this order is taxed. A negative amount is " +
          "refused; an order-level discount is the right instrument for that.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderFreeLineBodySchema,
        response: {
          201: draftOrderResponseSchema,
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
    postAdminDraftOrderFreeLine,
  );

  fastify.delete<{ Params: { id: string; lineId: string } }>(
    "/drafts/:id/lines/:lineId",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Take a line off a draft, releasing what it held",
        operationId: "removeOrderDraftLine",
        security: sec,
        params: draftOrderLineParamsSchema,
        headers: draftMutationHeadersSchema,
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
    deleteAdminDraftOrderLine,
  );

  fastify.put<{ Params: { id: string }; Body: { address: AddressSnapshot | null } }>(
    "/drafts/:id/address",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Set or clear where a draft is going",
        operationId: "setOrderDraftAddress",
        description:
          "Tax is re-resolved against the new destination, so reverse charge, an export or " +
          "another zone's rate can change with it — the whole order recomputes, not the address.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderAddressBodySchema,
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
    putAdminDraftOrderAddress,
  );

  fastify.get<{ Params: { id: string } }>(
    "/drafts/:id/shipping-options",
    {
      onRequest: deskView,
      schema: {
        tags: [tag],
        summary: "The shipping methods a draft order may take",
        operationId: "listOrderDraftShippingOptions",
        "x-stability": "experimental",
        description:
          "The methods `PUT /admin/orders/drafts/{id}/shipping` accepts for the draft as it is: " +
          "its lines at their current prices, its customer, its codes and its address, asked of " +
          "the same composition. Each is at the fee the draft would be charged, in the draft's " +
          "currency. Send an option's `methodId` and `methodKey` as `shippingMethodId` and " +
          "`shippingMethodKey`. Without a whole address only the methods that need none are " +
          "listed. Nothing is written.",
        security: sec,
        params: orderIdParamsSchema,
        response: {
          200: draftShippingOptionsResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          503: errorRef,
        },
      },
    },
    getAdminDraftOrderShippingOptions,
  );

  fastify.put<{ Params: { id: string }; Body: DraftShippingInput }>(
    "/drafts/:id/shipping",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Choose the courier, the delivery slot and its answers",
        operationId: "setOrderDraftShipping",
        description:
          "The method is validated by COMPOSING with it: the shop's `shipping_active` and " +
          "`shipping_allowed_methods` rules run and the real offers are re-quoted for this " +
          "destination and basket, so an unofferable method is refused with the same keyed error " +
          "checkout raises. The slot is validated here and BOOKED at finalisation — booking on " +
          "selection lets a week-old abandoned draft hold Saturday morning.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderShippingBodySchema,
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
    putAdminDraftOrderShipping,
  );

  fastify.post<{ Params: { id: string }; Body: { code: string } }>(
    "/drafts/:id/coupons",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Attach a code to a draft",
        operationId: "attachOrderDraftCoupon",
        description:
          "Through the same evaluator, the same per-shop limit and the same sequential " +
          "application order a cart uses, which is what makes a desk discount match a storefront " +
          "discount to the cent for the same basket.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderCouponBodySchema,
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
    postAdminDraftOrderCoupon,
  );

  fastify.delete<{ Params: { id: string; code: string } }>(
    "/drafts/:id/coupons/:code",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Detach one code from a draft",
        operationId: "detachOrderDraftCoupon",
        security: sec,
        params: draftOrderCouponParamsSchema,
        headers: draftMutationHeadersSchema,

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
    deleteAdminDraftOrderCoupon,
  );

  // Discretionary pricing (M39 T39.3). Its own permission, not the desk's:
  // composing an order and deciding what it costs are different rights, and the
  // owner's unbounded model (D39.1) makes the capability the whole control.
  fastify.put<{ Params: { id: string }; Body: OrderAdjustmentInput }>(
    "/drafts/:id/adjustment",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Take an operator's own amount off the whole order",
        operationId: "setOrderDraftAdjustment",
        description:
          "Either an amount or a percentage — a percentage is RESOLVED to minor units here and " +
          "stored resolved, never re-applied later against a base that has moved. A reason is " +
          "mandatory and is refused at the service, so no caller can reach past it. There is no " +
          "ceiling (M39 D39.1): `order_desk.discounts.create` is the control, and the audit row " +
          "carries the amount before and after.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderAdjustmentBodySchema,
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
    putAdminDraftOrderAdjustment,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/drafts/:id/adjustment",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Remove the discretionary discount",
        operationId: "removeOrderDraftAdjustment",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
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
    deleteAdminDraftOrderAdjustment,
  );

  fastify.put<{
    Params: { id: string; lineId: string };
    Body: { unitPriceCents: number | null; reason?: string };
  }>(
    "/drafts/:id/lines/:lineId/price",
    {
      onRequest: [fastify.authenticateAdmin, deskEdit],
      // A repeat after a lost answer was applied twice (#132).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Agree a price for one line, this once",
        operationId: "overrideOrderDraftLinePrice",
        description:
          "A DIFFERENT instrument from the order-level adjustment, deliberately: 'this piece, " +
          "this once, at this price' and '10% off this order' are constantly conflated and are " +
          "not the same thing. The catalogue price stays readable on the line — overwriting it " +
          "would make 'what did we discount, and from what' unanswerable a year later. Null " +
          "puts the catalogue price back.",
        security: sec,
        params: draftOrderLineParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderOverrideBodySchema,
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
    putAdminDraftOrderLineOverride,
  );

  fastify.put<{ Params: { id: string }; Body: { priceLocked: boolean } }>(
    "/drafts/:id/price-lock",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Freeze, or unfreeze, the operator's quoted prices",
        operationId: "setOrderDraftPriceLock",
        description:
          "A hand-negotiated price must survive a catalogue change. With the lock on, a " +
          "recomputation keeps the line prices and still recomputes tax, shipping and the " +
          "totals against them — the lock freezes the PRICES, not the arithmetic. It protects " +
          "what was QUOTED, not what has not been quoted yet: a new line added to a locked " +
          "draft still takes the current catalogue price. Deliberately a separate flag from the " +
          "concurrency version, because conflating them means freezing a price also blocks a " +
          "colleague.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderPriceLockBodySchema,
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
    putAdminDraftOrderPriceLock,
  );

  fastify.put<{ Params: { id: string }; Body: DraftProvenanceInput }>(
    "/drafts/:id/provenance",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Who gets credit, when the sale happened, and in what language",
        operationId: "setOrderDraftProvenance",
        description:
          "Backdating is bounded by a setting, refused outright for a FUTURE date, and audited " +
          "with the from and the to — moving revenue between periods is the accounting control " +
          "this raises, and an owner who wants it off sets the bound to zero. `createdAt` never " +
          "moves. Attribution never affects pricing. `createdByAdminId` is deliberately NOT " +
          "settable here: it comes from the acting session at finalisation.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderProvenanceBodySchema,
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
    putAdminDraftOrderProvenance,
  );

  fastify.put<{ Params: { id: string }; Body: { suppressed: boolean; reason?: string } }>(
    "/drafts/:id/suppression",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Silence the customer's copies for this order",
        operationId: "setOrderDraftSuppression",
        description:
          "An operator who has just agreed everything out loud does not want the system emailing " +
          "a confirmation of it. Its own capability (`order_desk.process`), a mandatory reason, " +
          "and recorded with who. OPS copies are unaffected: suppressing what the BUSINESS is " +
          "told is a different decision and nobody has asked for it.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderSuppressionBodySchema,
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
    putAdminDraftOrderSuppression,
  );

  fastify.post<{ Params: { id: string }; Body: FinaliseDraftInput }>(
    "/drafts/:id/finalise",
    {
      onRequest: deskProcess,
      schema: {
        tags: [tag],
        summary: "Turn a draft into a real order",
        operationId: "finaliseOrderDraft",
        description:
          "Re-composes with the shipping requirement back on, freezes the rules from the values " +
          "in force NOW rather than at draft creation, books the delivery slot in the same " +
          "transaction, takes its number from the same sequence a storefront order draws from, " +
          "and enters the workflow at the same state through the graph's own edge. Consent is " +
          "required and never inferred, and it is recorded as OPERATOR-RECORDED — a distinct " +
          "value from consent the customer gave themselves (M39 D39.4). A piece whose hold was " +
          "let go is held again where it is free; where somebody else has it, 409 " +
          "`order_desk.piece_taken` names it and nothing is written. A draft whose time is over " +
          "is 409 `order_desk.draft_expired`.",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderFinaliseBodySchema,
        response: {
          200: orderResponseSchema,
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
    postAdminFinaliseDraftOrder,
  );

  fastify.post<{ Params: { id: string }; Body: { reason?: string | null } }>(
    "/drafts/:id/abandon",
    {
      onRequest: deskEdit,
      schema: {
        tags: [tag],
        summary: "Give up on a draft order, releasing everything it held",
        operationId: "abandonOrderDraft",
        security: sec,
        params: orderIdParamsSchema,
        headers: draftMutationHeadersSchema,
        body: draftOrderAbandonBodySchema,
        response: {
          200: orderResponseSchema,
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
    postAdminAbandonDraftOrder,
  );

  fastify.post<{ Params: { id: string }; Body: { ttlHours?: number; replaceExisting?: boolean } }>(
    "/:id/payment-links",
    {
      onRequest: deskProcess,
      schema: {
        tags: [tag],
        summary: "Mint a link so the customer can pay this order",
        operationId: "mintOrderPaymentLink",
        description:
          "The token comes back ONCE and is unrecoverable afterwards: the database holds only " +
          "its hash, which is the difference between a leaked backup and a leaked backup that " +
          "also empties the order book. Bound to the order's payable amount at mint — an " +
          "operator who edits the order afterwards would otherwise collect the wrong sum and " +
          "never know. A draft is refused with 409 `order_payment.order_draft`: it has no move " +
          "to paid, so its money would have nowhere to go. So is a paid order, or one with " +
          "nothing left to pay (`checkout.order_not_payable`), and one that has ended " +
          "(`order_payment.order_ended`). `url` is the whole address, where the shop has set " +
          "`payment_link_path`.",
        security: sec,
        params: orderIdParamsSchema,
        body: paymentLinkMintBodySchema,
        response: {
          201: paymentLinkMintResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postAdminPaymentLink,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/payment-links",
    {
      onRequest: view,
      schema: {
        tags: [tag],
        summary: "The links minted for this order, and whether each still works",
        operationId: "listOrderPaymentLinks",
        description:
          "Never the tokens — the operator sees that a link exists and its status, never " +
          "anything they could pay with. The status says WHY a link no longer works, because " +
          "they are the one who has to mint the replacement; the payer is told nothing.",
        security: sec,
        params: orderIdParamsSchema,
        response: {
          200: paymentLinkListResponseSchema,
          401: errorRef,
          403: errorRef,
          // An order outside the caller's organisation, answered as an unknown
          // one (#1110) — it used to be an empty list for any id.
          404: errorRef,
        },
      },
    },
    getAdminPaymentLinks,
  );

  fastify.delete<{ Params: { id: string; linkId: string } }>(
    "/:id/payment-links/:linkId",
    {
      onRequest: deskProcess,
      schema: {
        tags: [tag],
        summary: "Revoke a payment link",
        operationId: "revokeOrderPaymentLink",
        security: sec,
        params: paymentLinkParamsSchema,
        response: {
          200: paymentLinkListResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteAdminPaymentLink,
  );

  fastify.post<{ Params: { id: string }; Body: RecordPaymentInput }>(
    "/:id/payments",
    {
      onRequest: deskPay,
      schema: {
        tags: [tag],
        summary: "Record money that arrived somewhere other than the gateway",
        operationId: "recordOrderPayment",
        description:
          "Bank transfer, cash, a card machine — for a relationship sale, most of it. Settles " +
          "through the SAME `driveOrderToPaid` a Stripe webhook uses, with the same effects and " +
          "the same event sequence: the money's provenance differs, the fulfilment does not. " +
          "Idempotent, refuses more than is owed, and behind its OWN capability, which no seeded " +
          "role that builds drafts holds — the person who composes an order must not also be the " +
          "person whose word marks it paid.",
        security: sec,
        params: orderIdParamsSchema,
        body: orderPaymentRecordBodySchema,
        response: {
          201: orderPaymentRecordResponseSchema,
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
    postAdminRecordPayment,
  );

  fastify.post<{ Params: { id: string }; Body: ReturnPaymentInput }>(
    "/:id/payments/returns",
    {
      onRequest: deskPay,
      schema: {
        tags: [tag],
        summary: "Record money that was given back by hand",
        operationId: "recordOrderPaymentReturn",
        description:
          "For money no gateway can give back: what an operator recorded, a transfer whose receipt " +
          "was confirmed, and what a gateway with no refund took (every redirect gateway): " +
          "`moneyByHand.heldCents`. `bankRef` keeps the transfer's reference. Nothing is sent; it states that the shop has returned it. Refuses more than " +
          "is held. A deposit given back leaves the order unpaid, so it can be cancelled. When a " +
          "paid order's last money goes back it becomes refunded, by its own move where the " +
          "workflow has one. Repeating a request with its `idempotencyKey` records nothing twice.",
        security: sec,
        params: orderIdParamsSchema,
        body: orderPaymentReturnBodySchema,
        response: {
          201: orderPaymentRecordResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postAdminReturnPayment,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/payments/excess-refund",
    {
      onRequest: [fastify.authenticateAdmin, process],
      // A repeat after a lost answer is the first answer again (#172).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Give back through the gateway what is held above the order's total",
        operationId: "refundOrderExcess",
        description:
          "For an order paid by card whose total an edit then brought down: gives back " +
          "`settlement.gatewayRefundableCents` and nothing more, from the newest charge first. The " +
          "order stays paid and in its state. The amount is worked out when it is sent, so a second " +
          "press sends nothing and is 409 `order_payment.no_excess_held`. Money taken by hand is " +
          "given back by hand (`POST …/payments/returns`). A gateway that refuses, or does not " +
          "answer, is the 502 of `POST …/refund`. Asks what that asks.",
        security: sec,
        params: orderIdParamsSchema,
        response: {
          201: orderExcessRefundResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          502: errorRef,
          503: errorRef,
        },
      },
    },
    postAdminExcessRefund,
  );

  // Editing an order that already EXISTS (M39 T39.1j). A separate surface from
  // the draft one, because a draft is a working document and this is a settled
  // financial record — and the rule that keeps it survivable is that no edit
  // ever moves money implicitly: it records what is owed or refundable and
  // leaves the settlement to an explicit act.
  fastify.get<{ Params: { id: string } }>(
    "/:id/edit-policy",
    {
      onRequest: view,
      schema: {
        tags: [tag],
        summary: "What may be edited on this order, and what it would leave owing",
        operationId: "getOrderEditPolicy",
        description:
          "Derived from the state's FLAGS (`paid`, `fulfilled`, `stockCommitted`), never from " +
          "its key — a switch on state keys works until a shop adds its own state, at which " +
          "point the policy silently has no opinion about it.",
        security: sec,
        params: orderIdParamsSchema,
        response: {
          200: orderEditPolicyResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAdminOrderEditPolicy,
  );

  fastify.post<{ Params: { id: string }; Body: EditOrderLineInput }>(
    "/:id/lines",
    {
      onRequest: [fastify.authenticateAdmin, edit],
      // A repeat after a lost answer is the first answer again (#172).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Add a line to an order that already exists",
        operationId: "addOrderLine",
        description:
          "Refused once the goods have left us, and refused once an invoice has been issued — " +
          "the credit-note path is M40's, and until it exists a blocked operator is better than " +
          "an invoice that no longer matches its order. When the state says the stock is " +
          "committed, the piece is taken with the line: sold through the same movement path a " +
          "settled order uses where the order is paid, held for the order where it is not. A " +
          "piece somebody else holds or bought is 409 `order_desk.piece_taken` and no line is " +
          "written. A price other than the catalogue's for this customer takes the desk's pricing " +
          "right (`order_desk.discounts.create`), else 403 `order_desk.pricing_not_permitted`. " +
          "The response carries what the change leaves OWED or REFUNDABLE; neither is " +
          "collected or paid out here.",
        security: sec,
        params: orderIdParamsSchema,
        body: orderEditLineBodySchema,
        response: {
          201: orderEditResponseSchema,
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
    postAdminOrderLine,
  );

  fastify.delete<{ Params: { id: string; lineId: string } }>(
    "/:id/lines/:lineId",
    {
      onRequest: edit,
      schema: {
        tags: [tag],
        summary: "Take a line off an order that already exists",
        operationId: "removeOrderLine",
        security: sec,
        params: orderLineParamsSchema,
        response: {
          200: orderEditResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    deleteAdminOrderLine,
  );

  fastify.put<{ Params: { id: string }; Body: { address: AddressSnapshot } }>(
    "/:id/address",
    {
      onRequest: edit,
      schema: {
        tags: [tag],
        summary: "Correct where an existing order is going",
        operationId: "correctOrderAddress",
        description:
          "Changes no money, so no invoice gate — but refused once the courier has it, because " +
          "an address the parcel is not going to is worse than no correction.",
        security: sec,
        params: orderIdParamsSchema,
        body: correctOrderAddressBodySchema,
        response: {
          200: orderEditResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    putAdminOrderAddress,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/refund",
    {
      onRequest: [fastify.authenticateAdmin, process],
      // A repeat after a lost answer is the first answer again (#172).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Refund a paid order via Stripe",
        operationId: "refundOrder",
        description:
          "Gives back what the gateways hold of the order and moves it to refunded. A gateway that " +
          "refuses is 502 `order_payment.refund_refused` (nothing went back) or " +
          "`order_payment.refund_refused_in_part` (an earlier payment's part did); one that never " +
          "answered is 502 `order_payment.refund_unanswered`, and the next press is 409 " +
          "`refund_resolution.attempt_unanswered` until somebody decides it. The order stays as it was.",
        security: sec,
        params: orderIdParamsSchema,
        response: {
          200: orderResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          502: errorRef,
          503: errorRef,
        },
      },
    },
    postAdminOrderRefund,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/close",
    {
      onRequest: process,
      schema: {
        tags: [tag],
        summary: "Close a finished order — freeze it into a settled period",
        operationId: "closeOrder",
        description:
          "Closing is an EDITING boundary, not a money boundary: a closed order refuses line, " +
          "price and address changes, and still accepts refunds and credit notes. Only a " +
          "finished order can be closed — delivered, cancelled or refunded alike.",
        security: sec,
        params: orderIdParamsSchema,
        response: {
          200: orderResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postAdminOrderClose,
  );

  fastify.post<{ Params: { id: string }; Body: RecordHandoverInput }>(
    "/:id/handover",
    {
      onRequest: process,
      schema: {
        tags: [tag],
        summary: "Record who physically received the goods, and when",
        operationId: "handoverOrder",
        description:
          "Three facts, not two: the recipient and the time come from the body, the operator who " +
          "gave it comes from the session and is never accepted from the caller. Recording it " +
          "again amends it and leaves both readings in the order's change history. A backdated " +
          "handover is bounded by the same window the desk applies to `effectiveAt`.",
        security: sec,
        params: orderIdParamsSchema,
        body: orderHandoverBodySchema,
        response: {
          200: adminOrderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postAdminOrderHandover,
  );

  fastify.post<{ Params: { id: string }; Body: { reason: string } }>(
    "/:id/reopen",
    {
      onRequest: reopen,
      schema: {
        tags: [tag],
        summary: "Reopen a closed order, on the record",
        operationId: "reopenOrder",
        description:
          "Requires `orders.reopen.create`, which `orders:manage` does not cover. The reason is " +
          "required and is kept: reopens are a history, so an order reopened twice has two rows.",
        security: sec,
        params: orderIdParamsSchema,
        body: orderReopenBodySchema,
        response: {
          200: orderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postAdminOrderReopen,
  );

  fastify.post<{ Params: { id: string; code: string }; Body: { reason: string } }>(
    "/:id/coupons/:code/release",
    {
      onRequest: couponRelease,
      schema: {
        tags: [tag],
        summary: "Hand a coupon redemption back",
        operationId: "releaseOrderCoupon",
        description:
          "Detaches the code from the order, which restores both the global count and that " +
          "customer's own entitlement — both are derived from paid orders carrying the code, so " +
          "there is no counter to correct. The order's total goes UP by what the code was worth " +
          "and the difference surfaces as `owedCents`; no money moves implicitly.",
        security: sec,
        params: {
          type: "object",
          required: ["id", "code"],
          properties: { id: { type: "string" }, code: { type: "string" } },
        },
        body: couponReleaseBodySchema,
        response: {
          200: couponReleaseResponseSchema,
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
    postAdminOrderCouponRelease,
  );

  fastify.get<{ Params: { id: string }; Querystring: { page?: number; pageSize?: number } }>(
    "/:id/reopens",
    {
      onRequest: view,
      schema: {
        tags: [tag],
        summary: "This order's reopen history, oldest first",
        operationId: "listOrderReopens",
        security: sec,
        params: orderIdParamsSchema,
        querystring: orderReopenListQuerySchema,
        response: {
          200: orderReopenListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAdminOrderReopens,
  );
}
