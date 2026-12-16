import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getBrand,
  getCollection,
  listBrands,
  listCollections,
} from "../../services/catalog/catalog-read.service.js";
import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";

type Paging = { page?: number; pageSize?: number };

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
  request: FastifyRequest<{ Params: { slug: string }; Querystring: Paging }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await getCollection(
        request.params.slug,
        request.query,
        request.server.config.PUBLIC_APP_URL,
        storefrontReadScope(request),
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
  request: FastifyRequest<{ Params: { slug: string }; Querystring: Paging }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await getBrand(
        request.params.slug,
        request.query,
        request.server.config.PUBLIC_APP_URL,
        storefrontReadScope(request),
      ),
    );
}
