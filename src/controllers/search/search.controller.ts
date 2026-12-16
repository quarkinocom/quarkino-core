import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { search } from "../../services/search/search.service.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";
import {
  storefrontReadScope,
  storefrontSettingsContext,
} from "../../services/organization/storefront-key.service.js";

function etagOf(payload: string): string {
  return `"${createHash("sha256").update(payload).digest("hex").slice(0, 32)}"`;
}

export async function getSearch(
  request: FastifyRequest<{
    Querystring: { q?: string; types?: string; locale?: string; page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  const result = await search(
    request.query,
    await getStorefrontUrl(storefrontSettingsContext(request)),
    null,
    storefrontReadScope(request),
  );

  const etag = etagOf(JSON.stringify(result));
  reply.header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(result);
}
