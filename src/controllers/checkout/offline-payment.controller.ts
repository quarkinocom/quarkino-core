import type { FastifyReply, FastifyRequest } from "fastify";
import { cartTokenOf } from "../../services/cart/cart-session.js";
import {
  startOfflinePaymentForOrder,
  submitOrderPaymentReceipt,
} from "../../services/checkout/offline-payment.service.js";
import { uploadPaymentReceipt } from "../../services/checkout/payment-receipt-upload.service.js";
import { BadRequestError, MediaTooLargeError } from "../../utils/app-error.js";

/**
 * The customer's side of an offline payment for an order: start the attempt,
 * upload the receipt, submit it. The operator's confirmation is the payments
 * module's (`controllers/payments/offline-payment.controller.ts`, M81 T81.7).
 */

export async function postStartOfflinePayment(
  request: FastifyRequest<{ Params: { orderId: string }; Body: { paymentMethodKey: string } }>,
  reply: FastifyReply,
) {
  const view = await startOfflinePaymentForOrder(
    request.params.orderId,
    request.authUserId ?? null,
    request.body.paymentMethodKey,
    cartTokenOf(request),
  );
  return reply.header("cache-control", "private, no-store").code(201).send({ payment: view });
}

export async function postSubmitReceipt(
  request: FastifyRequest<{
    Params: { orderId: string };
    Body: { reference?: string | null; receiptAssetId?: string | null };
  }>,
  reply: FastifyReply,
) {
  const view = await submitOrderPaymentReceipt(
    request.params.orderId,
    request.authUserId ?? null,
    {
      reference: request.body.reference ?? null,
      receiptAssetId: request.body.receiptAssetId ?? null,
    },
    cartTokenOf(request),
  );
  return reply.header("cache-control", "private, no-store").code(200).send({ payment: view });
}

/**
 * The receipt's bytes (#1091).
 *
 * Buffered rather than streamed, like every other customer-facing upload here:
 * the policy caps it at 10 MB and `file.file.truncated` is what reports a file
 * that hit the cap, so a larger one is refused with 413 rather than silently
 * stored short.
 */
export async function postPaymentReceiptUpload(
  request: FastifyRequest<{ Params: { orderId: string } }>,
  reply: FastifyReply,
) {
  const file = await request.file();
  if (!file) throw new BadRequestError({ messageKey: "media.file_required" });
  const body = await file.toBuffer();
  if (file.file.truncated) {
    throw new MediaTooLargeError({ messageKey: "media.file_too_large" });
  }
  const asset = await uploadPaymentReceipt({
    orderId: request.params.orderId,
    body,
    contentType: file.mimetype,
    originalName: file.filename,
    requesterUserId: request.authUserId ?? null,
    guestToken: cartTokenOf(request),
  });
  // The id and nothing else. A private asset has no public URL to hand back,
  // and the storage key is never a thing a caller is told.
  return reply
    .header("cache-control", "private, no-store")
    .code(201)
    .send({ assetId: asset.id, mimeType: asset.mimeType, originalName: asset.originalName });
}
