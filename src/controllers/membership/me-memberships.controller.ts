import type { FastifyReply, FastifyRequest } from "fastify";
import { attachMandate } from "../../services/membership/subscription.service.js";
import { getMyRenewalInvoicePdf } from "../../services/membership/renewal-invoice.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

/** `POST /me/memberships/{id}/card` (F-154): the owner is the session's, never the request's. */
export async function postMyMembershipCard(
  request: FastifyRequest<{ Params: { id: string }; Body: { mandateId: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await attachMandate(request.user.userId, request.params.id, request.body.mandateId));
}

/** `GET /me/memberships/{id}/renewals/{cycleNumber}/invoice`: the renewal's invoice as a PDF. */
export async function getMyRenewalInvoice(
  request: FastifyRequest<{ Params: { id: string; cycleNumber: number } }>,
  reply: FastifyReply,
) {
  const result = await getMyRenewalInvoicePdf(
    request.user.userId,
    request.params.id,
    request.params.cycleNumber,
    await resolveRequestLocale(request),
  );
  reply.header("cache-control", "private, no-store");
  if (result.kind === "file") {
    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `attachment; filename="${result.fileName}"`)
      .code(200)
      .send(result.pdf);
  }
  // Not finished: asking again re-queues, so the state is the retry contract.
  return reply.code(202).send({ render: result.render });
}
