import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getPublicTaxonomy,
  getPublicTermPage,
} from "../../services/taxonomy/taxonomy-read.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";
import { NotFoundError } from "../../utils/app-error.js";

const PUBLIC_CACHE = "public, max-age=300";

function baseUrl(request: FastifyRequest): string {
  return request.server.config.PUBLIC_APP_URL;
}

function etagOf(payload: string): string {
  return `"${createHash("sha256").update(payload).digest("hex").slice(0, 32)}"`;
}

/** Send `body` with a strong ETag; a matching `If-None-Match` short-circuits to 304. */
function sendCacheable(request: FastifyRequest, reply: FastifyReply, body: unknown) {
  const etag = etagOf(JSON.stringify(body));
  reply.header("cache-control", PUBLIC_CACHE).header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(body);
}

/** GET /taxonomies/:key — a vocabulary + its active term tree (404 if absent/inactive). */
export async function getTaxonomyTree(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  const taxonomy = await getPublicTaxonomy(
    request.params.key,
    baseUrl(request),
    await resolveRequestLocale(request),
    storefrontReadScope(request),
  );
  if (!taxonomy) throw new NotFoundError({ messageKey: "taxonomy.not_found" });
  return sendCacheable(request, reply, taxonomy);
}

/** GET /taxonomies/:key/terms/:slug — a term page (breadcrumb + children + entries). */
export async function getTermPage(
  request: FastifyRequest<{
    Params: { key: string; slug: string };
    Querystring: { includeSubtree?: boolean; page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  const { includeSubtree, page, pageSize } = request.query;
  const result = await getPublicTermPage(
    request.params.key,
    request.params.slug,
    baseUrl(request),
    {
      includeSubtree,
      page,
      pageSize,
    },
    await resolveRequestLocale(request),
    storefrontReadScope(request),
  );
  if (!result) throw new NotFoundError({ messageKey: "term.not_found" });
  return sendCacheable(request, reply, result);
}
