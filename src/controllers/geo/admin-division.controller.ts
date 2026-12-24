import type { FastifyReply, FastifyRequest } from "fastify";
import type { DivisionLevel } from "../../generated/prisma/client.js";
import {
  createDivisionForAdmin,
  deleteDivisionForAdmin,
  listDivisionsForAdmin,
  moveDivisionForAdmin,
  readDivisionForAdmin,
  reorderDivisionsForAdmin,
  searchDivisionsForAdmin,
  translateDivisionForAdmin,
  updateDivisionForAdmin,
  type CreateDivisionInput,
  type UpdateDivisionInput,
} from "../../services/geo/division-admin.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/** Every write to the gazetteer is an audited act: it moves what zones match. */
function audit(request: FastifyRequest, action: AuditActionValue, id: string) {
  return recordAudit(
    { actorId: request.user.userId, action, targetType: AuditTargetType.Division, targetId: id },
    request.log,
  );
}

type Id = { id: string };

export async function getDivisions(
  request: FastifyRequest<{
    Querystring: ListQueryInput & {
      parentId?: string;
      level?: DivisionLevel;
      countryCode?: string;
      isActive?: boolean;
      packKey?: string;
    };
  }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send(await listDivisionsForAdmin(request.query, locale));
}

export async function getDivisionSearch(
  request: FastifyRequest<{
    Querystring: {
      q: string;
      level?: DivisionLevel;
      isActive?: boolean;
      page?: number;
      pageSize?: number;
    };
  }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send(await searchDivisionsForAdmin(request.query, locale));
}

export async function getDivisionById(
  request: FastifyRequest<{ Params: Id }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send({ division: await readDivisionForAdmin(request.params.id, locale) });
}

export async function postDivision(
  request: FastifyRequest<{ Body: CreateDivisionInput }>,
  reply: FastifyReply,
) {
  const division = await createDivisionForAdmin(request.body);
  await audit(request, AuditAction.DivisionCreate, division.id);
  return reply.code(201).send({ division });
}

export async function patchDivision(
  request: FastifyRequest<{ Params: Id; Body: UpdateDivisionInput }>,
  reply: FastifyReply,
) {
  const division = await updateDivisionForAdmin(request.params.id, request.body);
  await audit(request, AuditAction.DivisionUpdate, division.id);
  return reply.code(200).send({ division });
}

export async function patchDivisionMove(
  request: FastifyRequest<{ Params: Id; Body: { parentId: string | null } }>,
  reply: FastifyReply,
) {
  const division = await moveDivisionForAdmin(request.params.id, request.body.parentId ?? null);
  await audit(request, AuditAction.DivisionMove, division.id);
  return reply.code(200).send({ division });
}

export async function patchDivisionReorder(
  request: FastifyRequest<{ Body: { parentId?: string | null; orderedIds: string[] } }>,
  reply: FastifyReply,
) {
  const parentId = request.body.parentId ?? null;
  const divisions = await reorderDivisionsForAdmin(parentId, request.body.orderedIds);
  await audit(request, AuditAction.DivisionReorder, parentId ?? "root");
  return reply.code(200).send({ divisions });
}

export async function deleteDivisionHandler(
  request: FastifyRequest<{ Params: Id }>,
  reply: FastifyReply,
) {
  await deleteDivisionForAdmin(request.params.id);
  await audit(request, AuditAction.DivisionDelete, request.params.id);
  return reply.code(204).send();
}

export async function putDivisionTranslation(
  request: FastifyRequest<{ Params: { id: string; locale: string }; Body: { name: string } }>,
  reply: FastifyReply,
) {
  const division = await translateDivisionForAdmin(
    request.params.id,
    request.params.locale,
    request.body.name,
  );
  await audit(request, AuditAction.DivisionUpdate, division.id);
  return reply.code(200).send({ division });
}
