import type { FastifyReply, FastifyRequest } from "fastify";
import { completeGatewayReturn } from "../../modules/payments/public/index.js";
import { BadGatewayError } from "../../utils/app-error.js";
import { noteAbuseFailure } from "../../services/security/ip-block.service.js";

/**
 * The redirect-gateway return, as the shop's client is answered (M62b T62.4).
 *
 * The return itself is the payments module's since M81 T81.8
 * (`services/payments/payment-return.service.ts`, which says what it trusts
 * and what it does not), and `GET /payments/return/{providerKey}` is its own
 * route, outside any shop feature. This one stays where gateways already
 * configured with it send the browser, calls the same function, and answers
 * the 200 body it always answered.
 *
 * ## GET, and why that is not a mistake
 *
 * A browser redirect is a GET, so the route has to be one. It changes state,
 * which a GET conventionally should not — but the change is idempotent, it is
 * driven by the gateway's answer rather than by the request, and the
 * alternative (a form auto-submitting a POST) would put an intermediate page
 * between a paying customer and their order for no security gain.
 */
export async function getPaymentReturn(
  request: FastifyRequest<{
    Params: { providerKey: string };
    Querystring: Record<string, string>;
  }>,
  reply: FastifyReply,
) {
  // An unknown provider throws through the ordinary error envelope, not a
  // bespoke body: a hand-rolled `{ error }` here would not match the route's
  // declared `errorRef` and Fastify would serialise it into a 500.
  const { status } = await completeGatewayReturn(request.params.providerKey, request.query);
  // The gateway did not answer: this route's body has three words, and none of
  // them is true yet (#338). `/payments/return` has a fourth, `pending`.
  if (status === "pending") {
    throw new BadGatewayError(undefined, { messageKey: "payment_gateway.gateway_unavailable" });
  }
  // Counted, never refused: this route records a payment already made (F-260).
  if (status === "failed")
    await noteAbuseFailure(request.ip, "commerce.payment_attempt", request.log);
  return reply.header("cache-control", "no-store").code(200).send({ status });
}
