import type { FastifyInstance } from "fastify";
import {
  getGatewayRedirect,
  getGatewayReturn,
  getPayableMethods,
  postGatewayReturn,
} from "../../controllers/payments/my-payments.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import { checkoutPaymentMethodsResponseSchema } from "../../models/payments/payment-method.schemas.js";
import {
  gatewayRedirectQuerySchema,
  gatewayReturnBodySchema,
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
  // A bank gateway posts the payer back as an HTML form (#157). Parsed here,
  // in this plugin's scope only, into the flat strings a return reads; a body
  // larger than any gateway's few fields is not a gateway's.
  fastify.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 16 * 1024 },
    (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    },
  );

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
          "`?payment=<id>&status=paid|failed|cancelled|pending`. `pending`: the gateway did not " +
          "answer, and the payment is asked about again on a schedule. A return that says it was " +
          "not paid closes the attempt only when the gateway says so too. A forged or unknown reference " +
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

  fastify.post<{
    Params: { providerKey: string };
    Querystring: Record<string, string>;
    Body: Record<string, string>;
  }>(
    "/return/:providerKey",
    {
      // A bank's page posts this from its own origin, and it reads no cookie.
      config: { crossSiteForm: true },
      schema: {
        tags: ["payments"],
        summary: "Return from a redirect payment gateway that posts the payer back",
        operationId: "postReturnFromGateway",
        "x-stability": "experimental",
        description:
          "The same return as the GET, for the bank gateways that send the payer back with an " +
          "auto-submitted form (Saman, Mellat, Sadad and their peers). The form's fields and the " +
          "query are read together and nothing in either is believed: the gateway is asked, its " +
          "answer compared with the attempt's amount, and the attempt settled once. Redirects " +
          "(303) as the GET does.",
        params: gatewayReturnParamsSchema,
        querystring: gatewayReturnQuerySchema,
        body: gatewayReturnBodySchema,
        response: {
          303: { type: "null", description: "Redirect to the payment's result page." },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    postGatewayReturn,
  );

  fastify.get<{ Params: { providerKey: string }; Querystring: { ref: string } }>(
    "/redirect/:providerKey",
    {
      schema: {
        tags: ["payments"],
        summary: "Send the payer to a gateway that takes a posted form",
        operationId: "redirectToGateway",
        "x-stability": "experimental",
        description:
          "An HTML page that posts the payer's browser to the gateway's own payment page, for " +
          "the gateways that accept no plain link (Behpardakht Mellat, Iran Kish, Asan " +
          "Pardakht). A payment started with one of them answers a `redirectUrl` here, so a " +
          "client sends the browser to `redirectUrl` as for any other gateway. 404 for a " +
          "reference the provider did not start or that is no longer waiting for a payment.",
        params: gatewayReturnParamsSchema,
        querystring: gatewayRedirectQuerySchema,
        response: {
          200: { type: "string", description: "The page that submits the form." },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getGatewayRedirect,
  );
}
