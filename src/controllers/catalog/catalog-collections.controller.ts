import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getBrand,
  getCollection,
  listBrands,
  listCollections,
} from "../../services/catalog/catalog-read.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";

type Paging = { page?: number; pageSize?: number };
type PagingWithCurrency = Paging & { currency?: string };

export async function getCollections(
  request: FastifyRequest<{ Querystring: Paging }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listCollections(
        request.query,
        request.server.config.PUBLIC_APP_URL,
        storefrontReadScope(request),
      ),
    );
}

export async function getCollectionBySlug(
  request: FastifyRequest<{ Params: { slug: string }; Querystring: PagingWithCurrency }>,
  reply: FastifyReply,
) {
  const { currency, ...paging } = request.query;
  return reply.code(200).send(
    await getCollection(
      request.params.slug,
      paging,
      request.server.config.PUBLIC_APP_URL,
      storefrontReadScope(request),
      // The cards are read for the reader the grid is read for (F-456):
      // their price list, the currency they asked for and their language.
      currency ?? null,
      request.authUserId ?? null,
      await resolveRequestLocale(request),
    ),
  );
}

export async function getBrands(
  request: FastifyRequest<{ Querystring: Paging }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listBrands(
        request.query,
        request.server.config.PUBLIC_APP_URL,
        storefrontReadScope(request),
      ),
    );
}

export async function getBrandBySlug(
  request: FastifyRequest<{ Params: { slug: string }; Querystring: PagingWithCurrency }>,
  reply: FastifyReply,
) {
  const { currency, ...paging } = request.query;
  return reply.code(200).send(
    await getBrand(
      request.params.slug,
      paging,
      request.server.config.PUBLIC_APP_URL,
      storefrontReadScope(request),
      // The cards are read for the reader the grid is read for (F-456):
      // their price list, the currency they asked for and their language.
      currency ?? null,
      request.authUserId ?? null,
      await resolveRequestLocale(request),
    ),
  );
}
