import { namePlaces } from "../../plugins/place-names.js";
import { multipartBody } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import {
  checkoutGuestOwner,
  postCheckout,
  postCheckoutPreview,
  postPay,
} from "../../controllers/checkout/checkout.controller.js";
import { postPaymentLinkLanding } from "../../controllers/checkout/payment-link.controller.js";
import { getPaymentReturn } from "../../controllers/checkout/payment-return.controller.js";
import {
  paymentLinkLandingResponseSchema,
  paymentLinkTokenBodySchema,
} from "../../models/order/order.schemas.js";
import {
  postStartOfflinePayment,
  postSubmitReceipt,
  postPaymentReceiptUpload,
} from "../../controllers/checkout/offline-payment.controller.js";
import {
  checkoutBodySchema,
  checkoutPreviewBodySchema,
  checkoutPreviewResponseSchema,
  orderIdParamsSchema,
  paymentSessionResponseSchema,
  startPaymentBodySchema,
} from "../../models/checkout/checkout.schemas.js";
import {
  checkoutPaymentMethodsQuerySchema,
  checkoutPaymentMethodsResponseSchema,
} from "../../modules/payments/public/index.js";
import { getCheckoutPaymentMethods } from "../../modules/payments/public/routes.js";
import {
  offlinePaymentResponseSchema,
  startOfflinePaymentBodySchema,
  submitReceiptBodySchema,
  paymentReceiptUploadResponseSchema,
} from "../../models/checkout/offline-payment.schemas.js";
import {
  paymentReturnParamsSchema,
  paymentReturnQuerySchema,
  paymentReturnResponseSchema,
} from "../../models/checkout/checkout.schemas.js";
import { orderResponseSchema } from "../../models/order/order.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { CheckoutBody } from "../../services/checkout/checkout.service.js";

/**
 * Checkout — turns the current cart into a PENDING_PAYMENT order. Guest checkout
 * is gated by the `checkout_guest_enabled` setting (403 when off for a guest).
 * Money is recomputed server-side; the pieces are held; consent is required.
 */
export default function checkoutRoutes(fastify: FastifyInstance) {
  fastify.addHook("preSerialization", namePlaces);
  fastify.post<{ Body: CheckoutBody }>(
    "/",
    {
      onRequest: fastify.authenticateOptional,
      // D49.6 — see the note on `/:orderId/pay`. Creating an order opens a
      // payment intent, so this spends; it is still not metered, because a guest
      // has no account to key against and refusing a paying customer costs more
      // than the extra intents. 20/minute per address.
      config: {
        rateLimit: { max: 20, timeWindow: "1 minute" },
        // A repeat of a checkout whose answer was lost is answered with the
        // order it placed, and places none. A guest is named by this
        // storefront's cart token; its hash is kept, never the token. The
        // answer is an order with an address and a phone: stored secret-boxed.
        idempotency: { required: false, sensitive: true, guestOwner: checkoutGuestOwner },
      },
      schema: {
        tags: ["checkout"],
        summary: "Create an order from the current cart",
        operationId: "placeOrder",
        description:
          "Requires a valid shipping option and (for home delivery) an address, plus accepted " +
          "consent. A guest without `checkout_guest_enabled` → 403; an empty cart or missing " +
          "address/consent → 400; a piece no longer available → 409. Two checkouts of one basket at " +
          "once: 409 `checkout.in_progress` to one, with `details.orderId` and `orderNumber` of the " +
          "order the other placed; absent while it is not placed yet, and then in that request's " +
          "own 201 or in the buyer's orders.",
        body: checkoutBodySchema,
        response: {
          201: orderResponseSchema,
          400: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    postCheckout,
  );

  fastify.post<{ Body: Omit<CheckoutBody, "consentAccepted"> }>(
    "/preview",
    {
      onRequest: fastify.authenticateOptional,
      // It prices the whole order, tax and courier included, so it costs what
      // a checkout's pricing costs; it opens no payment and places nothing.
      // The checkout's own rate, per address.
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        tags: ["checkout"],
        summary: "Price the order a checkout of the current cart would place",
        operationId: "previewOrder",
        description:
          "The body `POST /checkout/` takes, without `consentAccepted`. The basket is priced as " +
          "checkout prices it, the courier and the tax at the given address included, with the " +
          "same refusals; nothing is placed, held or redeemed, and an earlier unpaid order is " +
          "left as it is. With `useWallet`, `wallet` says how much the balance would apply and " +
          "how much it lacks. Send `money.totalMinor` back as `expectedTotalMinor` with " +
          "`POST /checkout/`: the total before store credit, whether or not `useWallet` is sent, " +
          "and never `payableMinor`.",
        body: checkoutPreviewBodySchema,
        response: {
          200: checkoutPreviewResponseSchema,
          400: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    postCheckoutPreview,
  );

  fastify.post<{ Body: { token: string } }>(
    "/pay-link",
    {
      // Rate-limited: this is the one public endpoint that takes a bearer token
      // for money.
      //
      // The limit is defence in depth rather than the defence. The token is 32
      // random bytes — 256 bits — so guessing it is infeasible at any rate, and
      // what this actually stops is scripted probing and the noise it makes.
      // Chosen against SHARED IPs deliberately: a household, an office proxy or
      // a hotel wifi is one address, and a bound tight enough to feel decisive
      // would lock out a second customer of the same shop rather than an
      // attacker.
      config: { rateLimit: { max: 30, timeWindow: "10 minutes" } },
      schema: {
        tags: ["checkout"],
        summary: "Pay an order from a link an operator sent",
        operationId: "payOrderByLink",
        description:
          "Resolves the token and starts the SAME payment flow a storefront customer uses, so " +
          "settlement, the webhook, the invoice and the workflow are identical. Every refusal " +
          "is the same refusal — a wrong token, an expired one, a revoked one and one whose " +
          "amount has moved are indistinguishable, because 404-for-missing and 410-for-expired " +
          "together tell an enumerator which orders exist. Confers no session and sets no cookie.",
        body: paymentLinkTokenBodySchema,
        response: {
          200: paymentLinkLandingResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          429: errorRef,
          503: errorRef,
        },
      },
    },
    postPaymentLinkLanding,
  );

  fastify.post<{ Params: { orderId: string }; Body: { storeCard?: boolean } }>(
    "/:orderId/pay",
    {
      onRequest: fastify.authenticateOptional,
      // D49.6 — a number chosen for checkout rather than the ceiling inherited
      // from the default. This endpoint spends (it opens a payment intent), but
      // it is not metered: a guest has no account, so metering would key them by
      // address, and 30/hour behind carrier-grade NAT refuses real customers at
      // the checkout. 20/minute is far above anything a person does and far
      // below the 6,000 attempts an hour the ceiling allows. Card testing is the
      // provider's fraud controls and the abuse gate, not this. The gate's
      // `commerce.payment_attempt` is counted where a redirect gateway's answer
      // comes back failed (F-260), and refuses a new attempt here once tripped.
      config: {
        rateLimit: { max: 20, timeWindow: "1 minute" },
        abuseActions: ["commerce.payment_attempt"],
      },
      schema: {
        tags: ["checkout"],
        summary: "Start (or resume) Stripe payment for an order",
        operationId: "payOrder",
        description:
          "Creates a Stripe PaymentIntent for the order total and returns the client secret + " +
          "publishable key — the card is entered on Stripe's side, never ours. Idempotent while " +
          "the order is unpaid; a paid/cancelled order → 409; an unknown/other-owner order → 404. " +
          "`storeCard` asks the gateway to keep the card for automatic renewal, and must be sent " +
          "HERE because the gateway records that agreement on the authorisation itself — nothing " +
          "after the money moves can stand in for it. Ignored for a guest order, a gateway that " +
          "cannot hold a stored card, or an order with no membership on it. It does NOT turn " +
          "renewal on: that is a separate consent, given at POST /me/memberships/{id}/auto-renew.",
        params: orderIdParamsSchema,
        body: startPaymentBodySchema,
        response: {
          200: paymentSessionResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          503: errorRef,
        },
      },
    },
    postPay,
  );

  fastify.post<{ Params: { orderId: string }; Body: { paymentMethodKey: string } }>(
    "/:orderId/offline-payment",
    {
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["checkout"],
        summary: "Start an offline (bank transfer) payment for an order (T29.25)",
        operationId: "startOfflinePayment",
        description:
          "Opens a manual payment attempt against an offline payment method — no gateway is " +
          "called; the customer pays by bank transfer and submits a receipt next. Returns the " +
          "attempt's tracking code + instructions. A non-offline/unknown method → 404/422; a " +
          "paid/other-owner order → 409/404.",
        params: orderIdParamsSchema,
        body: startOfflinePaymentBodySchema,
        response: {
          201: offlinePaymentResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postStartOfflinePayment,
  );

  fastify.post<{
    Params: { orderId: string };
    Body: { reference?: string | null; receiptAssetId?: string | null };
  }>(
    "/:orderId/offline-payment/receipt",
    {
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["checkout"],
        summary: "Submit an offline payment receipt for an order (T29.25)",
        operationId: "submitOfflinePaymentReceipt",
        description:
          "Attaches a bank reference and/or an uploaded receipt image to the order's offline " +
          "payment, moving it to CLAIMED for an admin to confirm. At least one proof is " +
          "required (400); no offline attempt to claim → 404.",
        params: orderIdParamsSchema,
        body: submitReceiptBodySchema,
        response: {
          200: offlinePaymentResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postSubmitReceipt,
  );

  fastify.post<{ Params: { orderId: string } }>(
    "/:orderId/offline-payment/receipt/upload",
    {
      // 🔴 `authenticateOptional`, matching the SUBMIT endpoint beside it
      // (#1091). A guest holding the order's `cart_token` may claim an offline
      // payment, so a door only signed-in customers could use would leave the
      // guest half of the flow with nothing but ids they were not meant to
      // have — which is the state this endpoint exists to end.
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["checkout"],
        summary: "Upload the receipt for this order's offline payment (#1091)",
        operationId: "uploadOfflinePaymentReceipt",
        description:
          "Multipart, field `file`; images and PDFs up to 10 MB. Answers `{ assetId }` to put " +
          "in `receiptAssetId` when the receipt is submitted. Stored PRIVATELY — a transfer " +
          "receipt names a bank account, and it is never served by the public media proxy. The " +
          "id is single-use and only THIS order's payment may cite it.",
        params: orderIdParamsSchema,
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: { name: "file", description: "The receipt: an image or a PDF, up to 10 MB." },
        }),
        response: {
          201: paymentReceiptUploadResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          413: errorRef,
          415: errorRef,
          422: errorRef,
        },
      },
      config: {
        // The claim-evidence shape: bounded per caller, generous enough for a
        // customer who photographs the slip badly twice before it is readable.
        rateLimit: { max: 20, timeWindow: "10 minutes" },
      },
    },
    postPaymentReceiptUpload,
  );

  /**
   * The redirect-gateway return (M62b T62.4, #2).
   *
   * On `/checkout` rather than `/webhooks` because it is neither a webhook nor
   * a machine caller: it is a customer's browser finishing a checkout, and
   * classifying it as `machine` would give it the `webhook` rate-limit tier —
   * whose generous number exists so a PROVIDER's retry is never dropped, which
   * is not the risk here.
   *
   * It therefore carries `public-unauthenticated`, keyed by address. It is
   * deliberately NOT `metered`, for D49.6's reason applied to the far end of
   * the same flow: metering keys a guest — who has no account — by address at
   * 30/hour, and the failure mode is refusing to record a payment the customer
   * has ALREADY made. A customer charged with no order is worse than any abuse
   * this would prevent, and there is nothing to abuse: the endpoint mints no
   * capability, discloses nothing, and can only cause a verify call about an
   * authority the caller would have to already know.
   */
  fastify.get<{ Params: { providerKey: string }; Querystring: Record<string, string> }>(
    "/return/:providerKey",
    {
      schema: {
        tags: ["checkout"],
        summary: "Return from a redirect payment gateway (T62.4)",
        operationId: "returnFromPaymentGateway",
        description:
          "Where a redirect gateway sends the customer's browser back. The query parameters are " +
          "NOT trusted: the provider makes its own server-to-server verify call and only the " +
          "gateway's answer settles the attempt. Idempotent — a double-click or a browser Back " +
          "settles nothing a second time. An unknown or forged authority is indistinguishable " +
          "from a cancelled payment. A gateway that did not answer is 502: nothing is settled, " +
          "and the payment is asked about again on a schedule. Answers 200 JSON, `status` " +
          "`confirmed`, `failed` or `cancelled`, and sends the browser nowhere; the return that " +
          "sends the payer on to `returnUrl` is `GET /payments/return/{providerKey}`.",
        params: paymentReturnParamsSchema,
        querystring: paymentReturnQuerySchema,
        response: {
          200: paymentReturnResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          502: errorRef,
        },
      },
    },
    getPaymentReturn,
  );

  fastify.get<{ Querystring: { currency?: string } }>(
    "/payment-methods",
    {
      schema: {
        tags: ["checkout"],
        summary: "The enabled payment methods for a currency (T29.25)",
        operationId: "listCheckoutPaymentMethods",
        description:
          "The online/offline payment methods a customer may pay with, filtered to the order's " +
          "currency. Only enabled methods whose provider is registered are returned.",
        querystring: checkoutPaymentMethodsQuerySchema,
        response: { 200: checkoutPaymentMethodsResponseSchema, 400: errorRef },
      },
    },
    getCheckoutPaymentMethods,
  );
}
