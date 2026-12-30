import type { FastifyReply, FastifyRequest } from "fastify";
import { buildSiteJsonLd } from "../../services/seo/site-jsonld.service.js";
import { buildRobots, buildSitemap } from "../../services/seo/sitemap.service.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";
import { resolveCanonical, type CanonicalQuery } from "../../services/seo/canonical.service.js";
import {
  storefrontReadScope,
  storefrontSettingsContext,
} from "../../services/organization/storefront-key.service.js";

function cacheable(reply: FastifyReply) {
  return reply.header("cache-control", "public, max-age=3600");
}

export async function getSiteJsonLd(request: FastifyRequest, reply: FastifyReply) {
  const organization = storefrontSettingsContext(request);
  const jsonLd = await buildSiteJsonLd({
    organization,
    webUrl: await getStorefrontUrl(organization),
    mediaBaseUrl: request.server.config.PUBLIC_APP_URL,
  });
  return cacheable(reply).code(200).send({ jsonLd });
}

export async function getSitemap(
  request: FastifyRequest<{ Querystring: { page?: number } }>,
  reply: FastifyReply,
) {
  const sitemap = await buildSitemap(
    await getStorefrontUrl(storefrontSettingsContext(request)),
    request.query.page ?? 1,
    storefrontReadScope(request),
  );
  return cacheable(reply).code(200).send(sitemap);
}

export async function getRobots(request: FastifyRequest, reply: FastifyReply) {
  const organization = storefrontSettingsContext(request);
  const robots = await buildRobots(await getStorefrontUrl(organization), organization);
  return cacheable(reply).code(200).send(robots);
}

/**
 * The canonical URL for a path or an entry (M65 T65.2, #505).
 *
 * NOT `cacheable`, unlike its neighbours, and the difference is the point: the
 * answer depends on the CALLER — a restricted entry is a 404 for one reader and
 * an answer for another, and the alternates list only the locales that reader
 * may see. A shared cache in front of this would serve one member's answer to
 * everybody, which is the disclosure the gate exists to prevent.
 */
export async function getCanonical(
  request: FastifyRequest<{ Querystring: CanonicalQuery }>,
  reply: FastifyReply,
) {
  const answer = await resolveCanonical(request.query, {
    userId: request.authUserId ?? null,
    storefrontUrl: await getStorefrontUrl(storefrontSettingsContext(request)),
    storefront: storefrontReadScope(request),
  });
  return reply.header("cache-control", "private, no-store").code(200).send(answer);
}
