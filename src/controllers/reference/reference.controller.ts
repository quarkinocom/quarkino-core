import type { FastifyReply, FastifyRequest } from "fastify";
import { getCountries, getProvinces } from "../../services/reference/reference.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { DivisionLevel } from "../../generated/prisma/client.js";
import {
  getPublicDivision,
  listPublicChildren,
  searchPublicDivisions,
} from "../../services/geo/division-public.service.js";

// Reference data changes rarely — allow a long shared cache.
const CACHE = "public, max-age=86400";

export async function listCountriesHandler(_request: FastifyRequest, reply: FastifyReply) {
  return reply
    .header("cache-control", CACHE)
    .code(200)
    .send(await getCountries());
}

export async function listProvincesHandler(
  request: FastifyRequest<{ Params: { code: string } }>,
  reply: FastifyReply,
) {
  return reply
    .header("cache-control", CACHE)
    .code(200)
    .send(await getProvinces(request.params.code, await resolveRequestLocale(request)));
}

// The tree below the provinces changes when an operator edits it or installs a
// pack, so an hour rather than a day: a retired place leaves the form within it.
const TREE_CACHE = "public, max-age=3600";

export async function listPublicDivisionsHandler(
  request: FastifyRequest<{ Querystring: { parentId: string; page?: number; pageSize?: number } }>,
  reply: FastifyReply,
) {
  return reply
    .header("cache-control", TREE_CACHE)
    .code(200)
    .send(await listPublicChildren(request.query, await resolveRequestLocale(request)));
}

export async function searchPublicDivisionsHandler(
  request: FastifyRequest<{
    Querystring: {
      q: string;
      country?: string;
      within?: string;
      level?: DivisionLevel;
      page?: number;
      pageSize?: number;
    };
  }>,
  reply: FastifyReply,
) {
  return reply
    .header("cache-control", TREE_CACHE)
    .code(200)
    .send(await searchPublicDivisions(request.query, await resolveRequestLocale(request)));
}

export async function getPublicDivisionHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .header("cache-control", TREE_CACHE)
    .code(200)
    .send(await getPublicDivision(request.params.id, await resolveRequestLocale(request)));
}
