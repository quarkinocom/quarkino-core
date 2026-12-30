import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { localeDirection } from "../../i18n/locales.js";
import { withDocumentLanguage } from "../../services/seo/sitemap/render.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { SITEMAP_INDEX_ROUTE, SITEMAP_SHARD_ROUTE } from "../../services/seo/sitemap/paths.js";
import { getSitemapIndex, getSitemapShard } from "../../services/seo/sitemap/shards.js";
import { NO_LOCALE } from "../../services/seo/sitemap/locale.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  storefrontReadScope,
  storefrontSettingsContext,
} from "../../services/organization/storefront-key.service.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";

/**
 * The sitemap DOCUMENTS (M47 T47.4b, T47.4c).
 *
 * Served from the materialised shards (D47.1): a crawler's request is an
 * indexed read of a stored body rather than a walk of the content tree. A miss
 * builds exactly the one missing shard and stores it, so a cold instance
 * answers correctly instead of 404ing until a job has run.
 *
 * Tokenless and cacheable — everything here is public by construction, because
 * the one exclusion predicate has already removed everything that is not.
 */
export default function sitemapDocumentRoutes(fastify: FastifyInstance) {
  // Resolved per request rather than closed over at registration: the address
  // is a setting now (#712), and a closure would serve whatever it was when the
  // server booted until the next restart.
  // And per storefront: with its key, an organisation's own documents at its own address.
  const webUrl = (request: FastifyRequest) => getStorefrontUrl(storefrontSettingsContext(request));

  fastify.get(
    SITEMAP_INDEX_ROUTE,
    {
      schema: {
        tags: ["sitemap"],
        summary: "The sitemap index, referencing every shard",
        operationId: "getSitemapIndexXml",
        description:
          "An index rather than a single file, because the protocol caps a sitemap at 50,000 " +
          "URLs and a file over the cap is rejected wholesale rather than truncated. Every " +
          "entry points at a shard this server will actually serve — an index promising a file " +
          "that 404s is worse than no index.",
        response: { 200: { type: "string" } },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = await getSitemapIndex(await webUrl(request), storefrontReadScope(request));
      return reply.type("application/xml").send(body);
    },
  );

  fastify.get<{ Params: { locale: string; index: string } }>(
    SITEMAP_SHARD_ROUTE,
    {
      schema: {
        tags: ["sitemap"],
        summary: "One shard of the sitemap",
        operationId: "getSitemapShardXml",
        params: {
          type: "object",
          required: ["locale", "index"],
          properties: {
            locale: { type: "string", maxLength: 16 },
            index: { type: "string", maxLength: 8 },
          },
          additionalProperties: false,
        },
        response: { 200: { type: "string" }, 400: errorRef, 404: errorRef },
      },
    },
    async (
      request: FastifyRequest<{ Params: { locale: string; index: string } }>,
      reply: FastifyReply,
    ) => {
      const index = Number(request.params.index);
      if (!Number.isInteger(index) || index < 0) return reply.callNotFound();
      const shard = await getSitemapShard(
        "xml",
        request.params.locale,
        index,
        await webUrl(request),
        storefrontReadScope(request),
      );
      if (!shard) return reply.callNotFound();
      return reply.type("application/xml").send(shard.body);
    },
  );

  fastify.get(
    "/sitemap.html",
    {
      schema: {
        tags: ["sitemap"],
        summary: "The human-readable sitemap",
        operationId: "getSitemapHtml",
        description:
          "Built from the SAME contributors and the SAME exclusion predicate as the XML, so the " +
          "two can never list different things. One document rather than shards: it is for a " +
          "person, and nobody pages through a sitemap.",
        response: { 200: { type: "string" }, 404: errorRef },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const shard = await getSitemapShard(
        "html",
        NO_LOCALE,
        0,
        await webUrl(request),
        storefrontReadScope(request),
      );
      if (!shard) return reply.callNotFound();
      // The page's language and direction are the request's (F-622).
      const locale = await resolveRequestLocale(request);
      return reply
        .type("text/html; charset=utf-8")
        .send(withDocumentLanguage(shard.body, locale, localeDirection(locale)));
    },
  );
}
