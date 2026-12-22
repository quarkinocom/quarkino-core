import type { FastifyReply, FastifyRequest } from "fastify";
import { providerCatalogue } from "../../services/notifications/providers/catalogue.js";

export function getProviderCatalogue(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(providerCatalogue());
}
