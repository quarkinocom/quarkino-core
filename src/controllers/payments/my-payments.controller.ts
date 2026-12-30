import type { FastifyReply, FastifyRequest } from "fastify";
import { noteAbuseFailure } from "../../services/security/ip-block.service.js";
import { getDefaultCurrency } from "../../services/currency/currency.service.js";
import {
  cancelOwnPayment,
  findOwnPayment,
  listOwnPayments,
  listPayableMethods,
  toPaymentRecord,
  type MyPaymentsQuery,
  type PaymentRecord,
} from "../../services/payments/my-payments.service.js";
import { submitReceipt, uploadReceipt } from "../../services/payments/payment-receipt.service.js";
import {
  completeGatewayReturn,
  returnDestination,
} from "../../services/payments/payment-return.service.js";
import { tellPaymentFailure } from "../../services/payments/payment-failure.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { reasonReader } from "./payment-reason.js";
import { gatewayRedirectPage } from "../../services/payments/payment-redirect.service.js";
import { startPayment } from "../../services/payments/payment-start.service.js";
import { IDEMPOTENCY_KEY_HEADER } from "../../services/idempotency/idempotency-store.js";
import { BadRequestError, MediaTooLargeError, NotFoundError } from "../../utils/app-error.js";

/**
 * A payment for any module's record, as a person makes one (M81 T81.8): the
 * methods on offer, starting a payment for a payable, the payer's own
 * payments, the receipt of an offline one, and the browser's return from a
 * gateway. Every answer about a payment is private to its payer.
 */

const PRIVATE = "private, no-store";

/** A payment as an answer carries it: what is told in words, in the reader's language. */
async function paymentReader(request: FastifyRequest) {
  const [reason, locale] = await Promise.all([
    reasonReader(request),
    resolveRequestLocale(request),
  ]);
  return (payment: PaymentRecord) => ({
    ...payment,
    rejectionReason: reason(payment.rejectionReason),
    failure: tellPaymentFailure(payment.failure, locale),
  });
}

/** Public: the enabled methods that can take a currency, for a kind of record. */
export async function getPayableMethods(
  request: FastifyRequest<{ Querystring: { currency?: string; kind?: string } }>,
  reply: FastifyReply,
) {
  const currencyCode =
    request.query.currency ?? (await getDefaultCurrency().catch(() => null))?.code ?? "EUR";
  const methods = await listPayableMethods({
    currencyCode,
    payableKind: request.query.kind ?? null,
  });
  return reply.header("cache-control", "no-store").send({ methods });
}

export async function postMyPayment(
  request: FastifyRequest<{
    Body: { payable: { kind: string; id: string }; methodKey: string; returnUrl?: string };
  }>,
  reply: FastifyReply,
) {
  const userId = request.user.userId;
  // The idempotency plugin answers a repeat of this request with the first
  // answer. The key also names the attempt, so a repeat that arrives after
  // the stored answer has aged out still opens no second one.
  const header = request.headers[IDEMPOTENCY_KEY_HEADER];
  const key = typeof header === "string" && header.trim() ? header.trim() : null;
  const payment = await startPayment({
    payable: request.body.payable,
    methodKey: request.body.methodKey,
    actor: { userId },
    returnUrl: request.body.returnUrl ?? null,
    idempotencyKey: key ? `me-pay:${userId}:${key}` : null,
  });
  return reply.header("cache-control", PRIVATE).code(201).send({ payment });
}

export async function getMyPayments(
  request: FastifyRequest<{ Querystring: MyPaymentsQuery }>,
  reply: FastifyReply,
) {
  const page = await listOwnPayments(request.user.userId, request.query);
  const items = page.items.map(await paymentReader(request));
  return reply.header("cache-control", PRIVATE).send({ ...page, items });
}

export async function getMyPayment(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const payment = await findOwnPayment(request.params.id, { userId: request.user.userId });
  if (!payment) throw new NotFoundError({ messageKey: "payments.payment_not_found" });
  const read = await paymentReader(request);
  return reply.header("cache-control", PRIVATE).send({ payment: read(payment) });
}

/**
 * The receipt's bytes. Buffered rather than streamed, like every other
 * customer-facing upload here: the policy caps it at 10 MB and
 * `file.file.truncated` is what reports a file that hit the cap, so a larger
 * one is refused with 413 rather than silently stored short.
 */
export async function postMyPaymentReceiptUpload(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const file = await request.file();
  if (!file) throw new BadRequestError({ messageKey: "media.file_required" });
  const body = await file.toBuffer();
  if (file.file.truncated) {
    throw new MediaTooLargeError({ messageKey: "media.file_too_large" });
  }
  const asset = await uploadReceipt(
    request.params.id,
    { body, contentType: file.mimetype, originalName: file.filename },
    { userId: request.user.userId },
  );
  // The id and nothing else. A private asset has no public URL to hand back,
  // and the storage key is never a thing a caller is told.
  return reply
    .header("cache-control", PRIVATE)
    .code(201)
    .send({ assetId: asset.id, mimeType: asset.mimeType, originalName: asset.originalName });
}

export async function postMyPaymentReceipt(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { reference?: string | null; receiptAssetId?: string | null };
  }>,
  reply: FastifyReply,
) {
  const { transaction } = await submitReceipt(
    request.params.id,
    {
      reference: request.body?.reference ?? null,
      receiptAssetId: request.body?.receiptAssetId ?? null,
    },
    { userId: request.user.userId },
  );
  const read = await paymentReader(request);
  return reply
    .header("cache-control", PRIVATE)
    .send({ payment: read(await toPaymentRecord(transaction)) });
}

export async function postMyPaymentCancel(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const payment = await cancelOwnPayment(request.params.id, { userId: request.user.userId });
  const read = await paymentReader(request);
  return reply.header("cache-control", PRIVATE).send({ payment: read(payment) });
}

/**
 * The browser's return from a redirect gateway. The gateway is asked, the
 * attempt is settled, and the browser is sent on to the page the payable kind
 * names, or the storefront's own.
 *
 * ## GET, and why that is not a mistake
 *
 * A browser redirect is a GET, so the route has to be one. It changes state,
 * which a GET conventionally should not — but the change is idempotent, it is
 * driven by the gateway's answer rather than by the request, and the
 * alternative (a form auto-submitting a POST) would put an intermediate page
 * between a paying customer and what they paid for, for no security gain.
 */
export async function getGatewayReturn(
  request: FastifyRequest<{
    Params: { providerKey: string };
    Querystring: Record<string, string>;
  }>,
  reply: FastifyReply,
) {
  const result = await completeGatewayReturn(request.params.providerKey, request.query);
  // A declined attempt counts toward `commerce.payment_attempt` (F-260). The
  // route itself declares no action: a block must never refuse the return of a
  // payment the payer has already made.
  if (result.status === "failed") {
    await noteAbuseFailure(request.ip, "commerce.payment_attempt", request.log);
  }
  return reply.header("cache-control", "no-store").redirect(await returnDestination(result), 303);
}

/**
 * The same return, POSTed (#157): most bank gateways send the payer back with
 * an auto-submitted form rather than a link. The body and the query are read
 * together, both untrusted, and the browser is sent on with a 303, which turns
 * the POST into a GET of the result page.
 */
export async function postGatewayReturn(
  request: FastifyRequest<{
    Params: { providerKey: string };
    Querystring: Record<string, string>;
    Body: Record<string, unknown> | undefined;
  }>,
  reply: FastifyReply,
) {
  const body = request.body && typeof request.body === "object" ? request.body : {};
  const result = await completeGatewayReturn(request.params.providerKey, {
    ...request.query,
    ...body,
  });
  if (result.status === "failed") {
    await noteAbuseFailure(request.ip, "commerce.payment_attempt", request.log);
  }
  return reply.header("cache-control", "no-store").redirect(await returnDestination(result), 303);
}

/**
 * The page that sends a payer's browser to a gateway that takes a POSTed form
 * and no link (#157): one form, submitted by a script whose hash is the only
 * script the page's policy allows, with a button for a browser that runs none.
 */
export async function getGatewayRedirect(
  request: FastifyRequest<{ Params: { providerKey: string }; Querystring: { ref: string } }>,
  reply: FastifyReply,
) {
  const page = await gatewayRedirectPage(request.params.providerKey, request.query.ref);
  return reply
    .header("cache-control", "no-store")
    .header("content-security-policy", page.policy)
    .header("referrer-policy", "strict-origin-when-cross-origin")
    .type("text/html; charset=utf-8")
    .send(page.html);
}
