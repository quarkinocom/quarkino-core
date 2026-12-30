import type { FastifyReply, FastifyRequest } from "fastify";
import {
  markPaymentLinkUsed,
  resolvePaymentLink,
} from "../../services/checkout/payment-link.service.js";
import { startPaymentForOrder } from "../../services/checkout/payment.service.js";
import { findOrderById } from "../../repositories/order/order.repository.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { NotFoundError } from "../../utils/app-error.js";
import { owedMinorOf } from "../../services/order/money-by-hand.js";

/**
 * The public landing for a payment link (M39 T39.5a).
 *
 * **Every refusal is the same refusal.** A wrong token, an expired one, a
 * revoked one and one whose amount has moved all answer with an identical 404
 * from this single branch — which rules out the natural implementation of
 * 404-for-missing and 410-for-expired, because those two answers together tell
 * an enumerator which order ids exist (AC5/AC7). The real reason goes to the
 * audit line, where it is useful and not disclosed.
 *
 * The response is a deliberate disclosure decision: anybody who obtains the URL
 * sees it. An order number to recognise the purchase by and an amount to
 * approve — no address, no line detail, no email.
 *
 * It confers no session and sets no cookie. Paying is the only thing this token
 * can do.
 */
export async function postPaymentLinkLanding(
  request: FastifyRequest<{ Body: { token: string } }>,
  reply: FastifyReply,
) {
  const resolved = await resolvePaymentLink(request.body.token);
  if (!resolved.ok) {
    await recordAudit(
      {
        actorId: null,
        action: AuditAction.PaymentLinkUsed,
        targetType: AuditTargetType.Order,
        targetId: null,
        // The REASON is recorded and never returned.
        metadata: { outcome: "refused", reason: resolved.reason },
      },
      request.log,
    );
    throw new NotFoundError({ messageKey: "payment_link.unusable" });
  }

  const order = await findOrderById(resolved.orderId);
  if (!order) throw new NotFoundError({ messageKey: "payment_link.unusable" });

  // Through the SAME payment flow a storefront customer uses, so settlement,
  // the webhook, the invoice and the workflow are identical (AC6). The link's
  // only job was to prove the bearer may pay this order.
  const owedCents = await owedMinorOf(order);
  const session = await startPaymentForOrder(order.id, null, true);
  await markPaymentLinkUsed(resolved.linkId);
  await recordAudit(
    {
      actorId: null,
      action: AuditAction.PaymentLinkUsed,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: { outcome: "started", linkId: resolved.linkId },
    },
    request.log,
  );

  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send({
      orderNumber: order.orderNumber,
      amountCents: owedCents,
      currency: order.currency,
      clientSecret: session.clientSecret,
      publishableKey: session.publishableKey,
      // A redirect gateway finishes on its own page (F-206): without its URL
      // the payer holding a link had nowhere to go, and the link was useless
      // on any instance whose gateway is a bank's.
      ...(session.redirectUrl ? { redirectUrl: session.redirectUrl } : {}),
    });
}
