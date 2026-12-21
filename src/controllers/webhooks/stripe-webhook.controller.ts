import type { FastifyReply, FastifyRequest } from "fastify";
import { constructWebhookEvent } from "../../lib/stripe/stripe.js";
import { handleStripeEvent } from "../../services/payments/stripe-webhook.service.js";
import {
  claimWebhookEvent,
  markWebhookEventHandled,
  releaseWebhookEvent,
} from "../../repositories/payments/webhook-event.repository.js";

/**
 * The Stripe webhook — the authoritative "paid" signal. The raw body (a string,
 * via the route-scoped parser) is verified against the endpoint secret before
 * anything is processed; an invalid/missing signature is a 400 with NO state
 * change.
 *
 * ## The event is CLAIMED before it is handled (#882)
 *
 * The claim is an insert against the event id, which is this table's primary
 * key, so the database decides the race and not a prior `SELECT`. A delivery
 * that loses the insert answers 200 and does nothing — it is, by definition, a
 * duplicate of one somebody else is already handling.
 *
 * **And the claim is released if the handler throws**, because a claim that
 * outlives a failed handler is worse than no claim at all: Stripe's retry would
 * arrive, find the row, and be told the event was handled. The 500 that follows
 * is what asks for that retry.
 *
 * **A claim that was never finished can be retaken (F-162).** A process that
 * dies inside the handler cannot release anything. The row carries when it was
 * claimed and whether the handler ended; a repeat that finds an unfinished claim
 * older than `WEBHOOK_CLAIM_STALE_MS` takes it over, and one still fresh is left
 * to its holder.
 */
export async function postStripeWebhook(request: FastifyRequest, reply: FastifyReply) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const signature = request.headers["stripe-signature"];

  // \u{1F534} An UNARMED deployment is not a bad request, and must not look like one
  // (#883).
  //
  // Three conditions used to collapse into one 400, so a deployment that never
  // set `STRIPE_WEBHOOK_SECRET` \u2014 a fresh white-label instance, a restored
  // environment, a rotated secret that did not land \u2014 answered byte-identically
  // to an attacker posting garbage. Stripe's dashboard shows a wall of 400s
  // either way, no order settles, and nothing anywhere says the endpoint was
  // never armed. The three sibling webhook surfaces answer that question in one
  // status code, and T30.22's acceptance criterion asks for it by name.
  //
  // 503 is within Stripe's contract: it treats any non-2xx as a failed delivery
  // and retries, which is the right behaviour for an endpoint that may be armed
  // a minute from now.
  if (!secret) return reply.code(503).send({ received: false });

  // The 400 stays for a request this endpoint could have verified and did not.
  // A missing signature header is a malformed request, not an unconfigured
  // deployment \u2014 answering 503 to it would tell every scanner the endpoint is
  // unarmed, which is the disclosure the 503 exists to make to OPERATORS.
  if (typeof signature !== "string" || typeof request.body !== "string") {
    return reply.code(400).send({ received: false });
  }

  let event;
  try {
    event = constructWebhookEvent(request.body, signature, secret);
  } catch {
    return reply.code(400).send({ received: false });
  }

  if (!(await claimWebhookEvent(event.id, event.type))) {
    return reply.code(200).send({ received: true }); // somebody else has it
  }

  try {
    await handleStripeEvent(event);
    await markWebhookEventHandled(event.id);
  } catch (error) {
    await releaseWebhookEvent(event.id);
    throw error;
  }

  return reply.code(200).send({ received: true });
}
