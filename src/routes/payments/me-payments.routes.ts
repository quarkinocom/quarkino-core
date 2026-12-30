import { multipartBody } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import {
  getMyPayment,
  getMyPayments,
  postMyPayment,
  postMyPaymentCancel,
  postMyPaymentReceipt,
  postMyPaymentReceiptUpload,
} from "../../controllers/payments/my-payments.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  myPaymentsQuerySchema,
  myPaymentsResponseSchema,
  paymentIdParamsSchema,
  paymentReceiptBodySchema,
  paymentReceiptUploadedSchema,
  paymentRecordResponseSchema,
  startPaymentBodySchema,
  startPaymentResponseSchema,
} from "../../models/payments/payment.schemas.js";
import type { MyPaymentsQuery } from "../../services/payments/my-payments.service.js";

/**
 * A person's own payments (M81 T81.8), under `/me/payments` and behind the
 * `payments` feature: start a payment for any record a module declares
 * payable, read it back, send the receipt of an offline one, withdraw one that
 * has not settled. Another person's payment is a 404 on every route.
 */
export default function mePaymentsRoutes(fastify: FastifyInstance) {
  const secured = [{ cookieAuth: [] }];
  const tags = ["payments"];

  fastify.post<{ Body: { payable: { kind: string; id: string }; methodKey: string } }>(
    "/",
    {
      onRequest: fastify.authenticate,
      // A repeated start opens a second attempt. With an `Idempotency-Key`
      // the repeat is answered with the first answer; the answer may carry a
      // gateway's client secret, so it is stored encrypted.
      config: {
        idempotency: { required: false, sensitive: true },
        // Refused once an address trips `commerce.payment_attempt` (F-260).
        abuseActions: ["commerce.payment_attempt"],
      },
      schema: {
        tags,
        summary: "Start a payment for a record a module declares payable",
        operationId: "startMyPayment",
        "x-stability": "experimental",
        description:
          "Opens one attempt for what the record owes NOW, read from the record by its payable " +
          "kind: the amount is never the caller's. `next` says how the payer finishes: " +
          "`redirect` (send the browser to `redirectUrl`), `client_secret` (a browser SDK), " +
          "`offline` (pay as `instructions` say, then send a receipt) or `relay` (another " +
          "party collects it). 404 `payments.payable_not_found` for an unknown kind, an " +
          "unknown record, somebody else's, and one that owes nothing; 422 " +
          "`payments.method_unavailable` and `payments.currency_not_supported`, both before " +
          "any gateway is called; 409 `payments.already_paid` and `payments.attempt_closed` " +
          "for an `Idempotency-Key` whose attempt has settled; 410 `payments.payable_expired`. " +
          "Send an `Idempotency-Key` header and a repeat of this request is answered with the " +
          "first answer.",
        security: secured,
        body: startPaymentBodySchema,
        response: {
          201: startPaymentResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          410: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    postMyPayment,
  );

  fastify.get<{ Querystring: MyPaymentsQuery }>(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags,
        summary: "The person's payments, newest first, by cursor",
        operationId: "listMyPayments",
        "x-stability": "experimental",
        description: "Filters: `status`, and `kind` (what the payment was for).",
        security: secured,
        querystring: myPaymentsQuerySchema,
        response: { 200: myPaymentsResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getMyPayments,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags,
        summary: "One of the person's payments",
        operationId: "getMyPayment",
        "x-stability": "experimental",
        description:
          "What a client reads after a gateway's return, and while a receipt waits for an " +
          "operator: the status, for a refused receipt the reason the operator gave, and in `failure` why " +
          "it ended without paying (null while it is open and once it is paid).",
        security: secured,
        params: paymentIdParamsSchema,
        response: {
          200: paymentRecordResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    getMyPayment,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/receipt/upload",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags,
        summary: "Upload the receipt of an offline payment",
        operationId: "uploadMyPaymentReceipt",
        "x-stability": "experimental",
        description:
          "Multipart, one file: an image or a PDF, up to 10 MB (the `payment_receipt` policy). " +
          "Stored PRIVATELY: a transfer receipt names a bank account, and it is never served " +
          "by the public media proxy. Answers the id to send as `receiptAssetId`; it is " +
          "single-use and only THIS payment may cite it. 409 `payments.not_awaiting_receipt` " +
          "for a payment that is not an open offline one.",
        security: secured,
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: { name: "file", description: "The receipt: an image or a PDF, up to 10 MB." },
        }),
        params: paymentIdParamsSchema,
        response: {
          201: paymentReceiptUploadedSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          413: errorRef,
          415: errorRef,
          422: errorRef,
        },
      },
    },
    postMyPaymentReceiptUpload,
  );

  fastify.post<{
    Params: { id: string };
    Body: { reference?: string | null; receiptAssetId?: string | null };
  }>(
    "/:id/receipt",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags,
        summary: "Send the proof of an offline payment (PENDING → CLAIMED)",
        operationId: "submitMyPaymentReceipt",
        "x-stability": "experimental",
        description:
          "A bank reference, an uploaded receipt, or both: at least one. The payment moves to " +
          "CLAIMED for an operator to confirm, once, and the operators are told. A second " +
          "proof for a payment already claimed is kept and moves nothing. 409 " +
          "`payments.not_awaiting_receipt` for a payment that is not an open offline one; 422 " +
          "for no proof at all, and for a receipt that is not this payment's own unspent upload.",
        security: secured,
        params: paymentIdParamsSchema,
        body: paymentReceiptBodySchema,
        response: {
          200: paymentRecordResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postMyPaymentReceipt,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/cancel",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags,
        summary: "Withdraw a payment that has not settled",
        operationId: "cancelMyPayment",
        "x-stability": "experimental",
        description:
          "A PENDING or CLAIMED payment of the caller's becomes CANCELLED, and what it was for " +
          "is told. Idempotent. 409 `payments.not_cancellable` once it has settled another way.",
        security: secured,
        params: paymentIdParamsSchema,
        response: {
          200: paymentRecordResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postMyPaymentCancel,
  );
}
