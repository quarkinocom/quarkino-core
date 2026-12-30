import { listEnabledLocales } from "../../services/i18n/locale-admin.service.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  capabilityForEntityType,
  getTranslatableEntity,
  isTranslatedAsRows,
  listTranslatableTypes,
  readTranslationRows,
  writeTranslatableEntity,
} from "../../services/i18n/admin-translate.service.js";
import { getCoverage } from "../../services/i18n/coverage.service.js";
import {
  hasCapability,
  type AnyCapability,
  NO_CAPABILITIES,
} from "../../services/authz/capabilities.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../../utils/app-error.js";

/**
 * The unified admin translation surface (M28 T28.9). Every read/write is guarded
 * by the capability its owner declares for the `entityType` (default-deny: a type
 * nothing composed declares is a 404, never open), so the one surface still
 * enforces per-model authz. A type translated as whole rows — content's
 * `entry` — is exposed read-only for symmetry, as its owner reads it (its group
 * under `sisterhood`, and no field); its writes
 * go through the dedicated sisterhood endpoints (T28.4). Which types exist is
 * each unit's contribution (`translatables`, M76 T76.2 #1318).
 */

/** The capability required for an entityType, as its owner declares it. */
function requiredCapability(entityType: string): AnyCapability {
  const capability = capabilityForEntityType(entityType);
  if (!capability) {
    throw new NotFoundError({
      messageKey: "translation.entity_type_not_translatable",
      params: { entityType },
    });
  }
  return capability;
}

/** Enforce the entityType's capability against the acting admin (403 otherwise). */
function assertCapability(request: FastifyRequest, entityType: string): AnyCapability {
  const capability = requiredCapability(entityType);
  if (!hasCapability(request.adminUser?.capabilities ?? NO_CAPABILITIES, capability)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  return capability;
}

export async function getTranslatableTypes(request: FastifyRequest, reply: FastifyReply) {
  const capabilities = request.adminUser?.capabilities ?? NO_CAPABILITIES;
  const types = listTranslatableTypes(capabilities);
  // To whoever writes in another language: a record's fields, or the system's own
  // messages. An administrator with no role is told nothing here either.
  const translates = types.length > 0 || hasCapability(capabilities, "messages:manage");
  return reply.code(200).send({ types, locales: translates ? await listEnabledLocales() : [] });
}

export async function getTranslatable(
  request: FastifyRequest<{ Params: { entityType: string; id: string } }>,
  reply: FastifyReply,
) {
  const { entityType, id } = request.params;
  assertCapability(request, entityType);
  const rows = await readTranslationRows(entityType, id, request.adminUser!);
  if (rows) return reply.code(200).send(rows);
  return reply
    .code(200)
    .send(
      await getTranslatableEntity(
        entityType,
        id,
        request.adminUser!.organization.id,
        request.adminUser!.capabilities,
      ),
    );
}

export async function putTranslatable(
  request: FastifyRequest<{
    Params: { entityType: string; id: string };
    Body: { locale: string; values: Record<string, string | Record<string, string>> };
  }>,
  reply: FastifyReply,
) {
  const { entityType, id } = request.params;
  assertCapability(request, entityType);
  if (isTranslatedAsRows(entityType)) {
    // Entry translations are whole rows (sisterhood), not field maps — the
    // unified write can't create them; direct the caller to the entry endpoints.
    throw new ValidationError(
      { entityType: "translation.entity_type_not_translatable" },
      { messageKey: "translation.entity_type_not_translatable", params: { entityType } },
    );
  }
  const view = await writeTranslatableEntity(
    entityType,
    id,
    request.body.locale,
    request.body.values,
    request.adminUser!,
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.TranslationWrite,
      targetType: AuditTargetType.Translation,
      targetId: `${entityType}:${id}`,
      metadata: { locale: request.body.locale, fields: Object.keys(request.body.values).join(",") },
    },
    request.log,
  );
  return reply.code(200).send(view);
}

export async function getCoverageReport(
  request: FastifyRequest<{ Querystring: { entityType: string; locale: string; limit?: number } }>,
  reply: FastifyReply,
) {
  const { entityType, locale, limit } = request.query;
  assertCapability(request, entityType);
  return reply
    .code(200)
    .send(
      await getCoverage(
        entityType,
        locale,
        request.adminUser!.organization.id,
        request.adminUser!.capabilities,
        { limit },
      ),
    );
}
