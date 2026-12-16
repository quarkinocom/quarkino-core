import type { FastifyReply, FastifyRequest } from "fastify";
import { confirm, subscribe, unsubscribe } from "../services/newsletter.service.js";
import type { SubscribeBody } from "../schemas/newsletter.types.js";
import { getStorefrontUrl } from "../../../../services/settings/storefront-url.js";

export async function postSubscribe(
  request: FastifyRequest<{ Body: SubscribeBody }>,
  reply: FastifyReply,
) {
  const result = await subscribe({
    email: request.body.email,
    source: request.body.source,
    confirmBaseUrl: request.server.config.PUBLIC_APP_URL,
    // `authUserId` and not `request.user.userId`: the optional-auth hook sets it
    // only for a live, active account, so a deactivated session cannot take the
    // owner's branch (#909).
    requesterUserId: request.authUserId ?? null,
  });
  return reply.code(200).send(result);
}

export async function getConfirm(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  const { status } = await confirm(request.params.token);
  // This endpoint is opened by a browser via the emailed link, so we redirect
  // to a branded storefront page instead of returning JSON — the frontend
  // never has to handle the token itself.
  const target = new URL("/newsletter/confirmed", await getStorefrontUrl());
  target.searchParams.set("status", status);
  return reply.redirect(target.toString());
}

export async function getUnsubscribe(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  const { status } = await unsubscribe(request.params.token);
  // Opened from a one-click link in an email — redirect to a branded page.
  const target = new URL("/newsletter/unsubscribed", await getStorefrontUrl());
  target.searchParams.set("status", status);
  return reply.redirect(target.toString());
}
