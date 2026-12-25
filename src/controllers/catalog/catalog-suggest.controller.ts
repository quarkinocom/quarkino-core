import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { suggestCatalog } from "../../services/catalog/catalog-suggest.service.js";
import { SUGGEST_DEFAULT_LIMIT } from "../../models/catalog/catalog-suggest.schemas.js";
import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";

export async function getSuggestions(
  request: FastifyRequest<{ Querystring: { q: string; limit?: number; currency?: string } }>,
  reply: FastifyReply,
) {
  const { q, limit, currency } = request.query;
  return reply.code(200).send(
    await suggestCatalog(
      q,
      limit ?? SUGGEST_DEFAULT_LIMIT,
      request.server.config.PUBLIC_APP_URL,
      currency ?? null,
      // Server-resolved only, as on the product list (T29.10 AC10).
      request.authUserId ?? null,
      storefrontReadScope(request),
      await resolveRequestLocale(request),
    ),
  );
}
