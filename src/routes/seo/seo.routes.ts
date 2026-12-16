import type { FastifyInstance } from "fastify";
import {
  getCanonical,
  getRobots,
  getSitemap,
  getSiteJsonLd,
} from "../../controllers/seo/seo.controller.js";
import {
  canonicalQuerySchema,
  canonicalResponseSchema,
  jsonLdResponseSchema,
  robotsResponseSchema,
  sitemapQuerySchema,
  sitemapResponseSchema,
} from "../../models/seo/seo.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { CanonicalQuery } from "../../services/seo/canonical.service.js";

/**
 * Public SEO data the storefront renders (M8). Tokenless + cacheable — no
 * admin-only data is ever exposed here.
 */
export default function seoRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/site",
    {
      schema: {
        tags: ["seo"],
        summary: "Site-wide JSON-LD (Organization + WebSite) from settings",
        operationId: "getSeoSiteSchema",
        response: { 200: jsonLdResponseSchema },
      },
    },
    getSiteJsonLd,
  );

  fastify.get(
    "/sitemap",
    {
      schema: {
        tags: ["seo"],
        summary: "Sitemap data: every indexable published URL with lastmod",
        operationId: "getSitemapData",
        description:
          "Served from the same stored documents as the XML sitemap, rebuilt on the same debounce, " +
          "so a publish reaches all three formats together. Paged at the sitemap protocol's " +
          "50,000 URLs per file rather than at a page size of the caller's choosing: a file over " +
          "the cap is rejected by crawlers wholesale rather than truncated.",
        querystring: sitemapQuerySchema,
        response: { 200: sitemapResponseSchema, 400: errorRef },
      },
    },
    getSitemap,
  );

  fastify.get(
    "/robots",
    {
      schema: {
        tags: ["seo"],
        summary: "Robots rules + sitemap URL (from settings)",
        operationId: "getSeoRobots",
        response: { 200: robotsResponseSchema },
      },
    },
    getRobots,
  );

  fastify.get<{ Querystring: CanonicalQuery }>(
    "/canonical",
    {
      // 🔒 Optional auth, like the public entry read: a restricted entry is a
      // 404 for anybody who may not see it, so the identity has to be resolved
      // BEFORE the lookup rather than after it.
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["seo"],
        summary: "The canonical URL for a path or an entry, with its locale alternates",
        operationId: "getSeoCanonical",
        querystring: canonicalQuerySchema,
        response: { 200: canonicalResponseSchema, 400: errorRef, 404: errorRef, 422: errorRef },
      },
    },
    getCanonical,
  );
}
