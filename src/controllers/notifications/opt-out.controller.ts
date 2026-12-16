import type { FastifyReply, FastifyRequest } from "fastify";
import { optOutOfMarketing } from "../../services/notifications/marketing-opt-out.service.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";

/**
 * The link a soft opt-in message carries (#1330). Opened from an email, so it
 * is a GET that redirects to a page of the storefront, as the newsletter's
 * unsubscribe link is. Following it twice does what following it once did.
 */
export async function optOut(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  const done = await optOutOfMarketing(request.params.token);
  const target = new URL("/notifications/opted-out", await getStorefrontUrl());
  target.searchParams.set("status", done ? "opted_out" : "invalid");
  return reply.redirect(target.toString());
}
