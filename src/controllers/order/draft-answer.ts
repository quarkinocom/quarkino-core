import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  deliveryAnswersOf,
  presentOrdersForOperator,
} from "../../services/order/admin-order-view.js";
import type { DraftOrder } from "../../services/order/order-desk.service.js";

/**
 * A draft, with the codes this request took off it and why (F-117).
 *
 * A code is judged again on every pass, and one that no longer applies leaves.
 * The operator is on the phone with somebody who was told a total: they hear
 * about it here, in the cart's own shape, or not at all.
 */
export async function sendDraft(
  request: FastifyRequest,
  reply: FastifyReply,
  draft: DraftOrder,
  code = 200,
) {
  const locale = await resolveRequestLocale(request);
  // What was chosen comes back, so a page opened again can show it (#348).
  const [presented] = await presentOrdersForOperator([draft]);
  return reply.code(code).send({
    order: { ...presented!, deliveryFormAnswers: deliveryAnswersOf(draft.deliveryFormAnswers) },
    couponsDropped: draft.couponsDropped.map((drop) => ({
      code: drop.couponCode,
      reason: resolveMessage(drop.reasonKey, locale, {
        ...(drop.reasonParams ? { params: drop.reasonParams } : {}),
        fallback: drop.reasonKey,
      }),
    })),
    // What stops the draft being priced as it stands, worded for the caller (F-513).
    problems: draft.problems.map((problem) => ({
      key: problem.key,
      fields: problem.fields,
      message: resolveMessage(problem.key, locale, {
        ...(problem.params ? { params: problem.params } : {}),
        fallback: problem.key,
      }),
    })),
  });
}
