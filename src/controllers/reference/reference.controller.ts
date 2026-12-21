import type { FastifyReply, FastifyRequest } from "fastify";
import { getCountries, getProvinces } from "../../services/reference/reference.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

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
