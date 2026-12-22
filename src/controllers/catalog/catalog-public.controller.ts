import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getCatalogFacets,
  getProduct,
  listProductCards,
} from "../../services/catalog/catalog-read.service.js";
import { resolveVariant } from "../../services/catalog/variant-read.js";
import type { ProductSearchInput } from "../../services/catalog/product-query.service.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";
import {
  storefrontReadScope,
  storefrontSettingsContext,
} from "../../services/organization/storefront-key.service.js";

export async function getProducts(
  request: FastifyRequest<{ Querystring: ProductSearchInput & { currency?: string } }>,
  reply: FastifyReply,
) {
  const { currency, ...filters } = request.query;
  return reply.code(200).send(
    await listProductCards(
      filters,
      request.server.config.PUBLIC_APP_URL,
      currency ?? null,
      // Server-resolved only: the buyer's group comes from their session,
      // never from anything the client can put in the request (T29.10 AC10).
      request.authUserId ?? null,
      storefrontReadScope(request),
      await resolveRequestLocale(request),
    ),
  );
}

export async function getFacets(
  request: FastifyRequest<{ Querystring: ProductSearchInput }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(
    await getCatalogFacets(
      request.query,
      // The same reader the grid is read for (F-455): a member's counts hold
      // the members-only pieces their grid shows.
      request.authUserId ?? null,
      storefrontReadScope(request),
      await resolveRequestLocale(request),
    ),
  );
}

export async function getProductBySlug(
  request: FastifyRequest<{ Params: { slug: string }; Querystring: { currency?: string } }>,
  reply: FastifyReply,
) {
  const { PUBLIC_APP_URL } = request.server.config;
  const PUBLIC_WEB_URL = await getStorefrontUrl(storefrontSettingsContext(request));
  return reply.code(200).send(
    await getProduct(
      request.params.slug,
      // The row is looked up in the instance's own language (F-257); the badge
      // below is the reader's.
      undefined,
      PUBLIC_APP_URL,
      PUBLIC_WEB_URL,
      request.query.currency ?? null,
      request.authUserId ?? null,
      storefrontReadScope(request),
      await resolveRequestLocale(request),
    ),
  );
}

/**
 * Which variant the chosen options are. Read through the product's own page
 * read, so it is found, gated and priced exactly as the page is.
 */
export async function getProductVariant(
  request: FastifyRequest<{
    Params: { slug: string };
    Querystring: { option: string | string[]; currency?: string };
  }>,
  reply: FastifyReply,
) {
  const { PUBLIC_APP_URL } = request.server.config;
  const PUBLIC_WEB_URL = await getStorefrontUrl(storefrontSettingsContext(request));
  const page = await getProduct(
    request.params.slug,
    undefined,
    PUBLIC_APP_URL,
    PUBLIC_WEB_URL,
    request.query.currency ?? null,
    request.authUserId ?? null,
    storefrontReadScope(request),
    await resolveRequestLocale(request),
  );
  const chosen = Array.isArray(request.query.option)
    ? request.query.option
    : [request.query.option];
  return reply.code(200).send({ variant: resolveVariant(page, chosen) });
}
