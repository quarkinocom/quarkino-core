import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { providerCatalogue } from "../../services/notifications/providers/catalogue.js";

export async function getProviderCatalogue(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(await providerCatalogue(await resolveRequestLocale(request)));
}
