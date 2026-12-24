import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  getDivisionPackForAdmin,
  listDivisionPacksForAdmin,
  previewDivisionPackUninstall,
  requestDivisionPackInstall,
  requestDivisionPackUninstall,
} from "../../services/geo/packs/division-pack.service.js";

type Key = { key: string };

export async function getDivisionPacks(request: FastifyRequest, reply: FastifyReply) {
  const locale = await resolveRequestLocale(request);
  return reply.send({ items: await listDivisionPacksForAdmin(locale) });
}

export async function getDivisionPack(
  request: FastifyRequest<{ Params: Key }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.send(await getDivisionPackForAdmin(request.params.key, locale));
}

export async function postDivisionPackInstall(
  request: FastifyRequest<{ Params: Key; Querystring: { adopt?: boolean } }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const pack = await requestDivisionPackInstall(request.params.key, request.user.userId, locale, {
    adopt: request.query.adopt === true,
  });
  return reply.code(202).send(pack);
}

export async function postDivisionPackUninstall(
  request: FastifyRequest<{ Params: Key; Querystring: { dryRun?: boolean } }>,
  reply: FastifyReply,
) {
  if (request.query.dryRun) {
    return reply.send(await previewDivisionPackUninstall(request.params.key));
  }
  const locale = await resolveRequestLocale(request);
  const pack = await requestDivisionPackUninstall(request.params.key, request.user.userId, locale);
  return reply.code(202).send(pack);
}
