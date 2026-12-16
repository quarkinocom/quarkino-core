import type { FastifyInstance } from "fastify";
import {
  getGatewayReturn,
  getPayableMethods,
} from "../../controllers/payments/my-payments.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import { checkoutPaymentMethodsResponseSchema } from "../../models/payments/payment-method.schemas.js";
import {
  gatewayReturnParamsSchema,
  gatewayReturnQuerySchema,
  payableMethodsQuerySchema,
} from "../../models/payments/payment.schemas.js";

/**
 * The public half of a payment for any module's record (M81 T81.8), under
 * `/payments` and behind the `payments` feature: the methods a payer may
 * choose among, and the browser's return from a redirect gateway. Neither
 * needs a shop, which is what `/checkout/payment-methods` and
 * `/checkout/return/{providerKey}` do.
 */
export default function paymentsRoutes(fastify: FastifyInstance) {
  fastify.get<{ Querystring: { currency?: string; kind?: string } }>(
    "/methods",
    {
      schema: {
        tags: ["payments"],
        summary: "The enabled payment methods for a currency and a kind of record",
        operationId: "listPayableMethods",
        "x-stability": "experimental",
        description:
          "The methods a payer may choose among: enabled, their provider registered and able " +
          "to settle the currency (the instance's default when `currency` is omitted). With " +
          "`kind`, the list is empty for a kind no enabled module declares. Carries no " +
          "credentials.",
        querystring: payableMethodsQuerySchema,
        response: { 200: checkoutPaymentMethodsResponseSchema, 400: errorRef },
      },
    },
    getPayableMethods,
  );

  /**
   * NOT rate-limited by route config, for the reason the checkout's return is
   * not: the caller is a browser arriving from a gateway, once per payment,
   * and the failure mode of a tight limit is refusing to record a payment the
   * payer has already made. The gateway's own verification is the throttle.
   */
  fastify.get<{ Params: { providerKey: string }; Querystring: Record<string, string> }>(
    "/return/:providerKey",
    {
      schema: {
        tags: ["payments"],
        summary: "Return from a redirect payment gateway, for a payment of any kind",
        operationId: "returnFromGateway",
        "x-stability": "experimental",
        description:
          "Where a redirect gateway sends the browser back. Nothing in the query is believed: " +
          "the gateway is asked what happened, its answer is compared with the attempt's " +
          "amount, and the attempt is settled once. The browser is then redirected (303) to " +
          "the page the payable kind names, or to the storefront's `/payments/result`, with " +
          "`?payment=<id>&status=paid|failed|cancelled`. A forged or unknown reference " +
          "settles nothing and is redirected as a cancelled payment is, naming no payment. " +
          "An unknown provider, or one that does not finish on a return, is 404.",
        params: gatewayReturnParamsSchema,
        querystring: gatewayReturnQuerySchema,
        response: {
          303: { type: "null", description: "Redirect to the payment's result page." },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getGatewayReturn,
  );
}
