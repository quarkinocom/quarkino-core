import type { FastifyReply, FastifyRequest } from "fastify";
import { getPublicSettings } from "../../services/settings/settings.service.js";

/**
 * Public site settings for the storefront (name, logos, contact, social, …).
 * Only `isPublic` fields; logos resolve to proxied /media URLs. Long-cached.
 */
export async function getSettingsPublic(request: FastifyRequest, reply: FastifyReply) {
  const settings = await getPublicSettings(request.server.config.PUBLIC_APP_URL);
  return reply.header("cache-control", "public, max-age=300").code(200).send({ settings });
}
