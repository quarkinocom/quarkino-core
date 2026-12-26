import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  createContentFieldDef,
  deactivateContentFieldDef,
  editContentFieldDef,
  getContentField,
  listContentFieldDefs,
  removeContentFieldDef,
} from "../../services/content/content-field-admin.service.js";
import {
  attachFieldToType,
  updateFieldOnType,
  createContentTypeDef,
  detachFieldFromType,
  editContentTypeDef,
  getContentType,
  listContentTypeDefs,
  reorderTypeFields,
} from "../../services/content/content-type-admin.service.js";
import type { ContentTypeKind } from "../../generated/prisma/enums.js";
import type {
  AttachFieldBody,
  UpdateAttachedFieldBody,
  CreateContentFieldBody,
  CreateContentTypeBody,
  ReorderFieldsBody,
  UpdateContentFieldBody,
  UpdateContentTypeBody,
} from "../../models/content/content-admin.types.js";
import type { PageRequest } from "../../utils/pagination.js";
import { adminAccess } from "../../services/authz/admin-access.js";

// ---- fields ----

export async function getContentFields(
  request: FastifyRequest<{ Querystring: { includeInactive?: boolean } & PageRequest }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await listContentFieldDefs(request.query.includeInactive === true, request.query));
}

export async function postContentField(
  request: FastifyRequest<{ Body: CreateContentFieldBody }>,
  reply: FastifyReply,
) {
  return reply.code(201).send({
    field: await createContentFieldDef(
      request.body,
      adminAccess(request.adminUser!, "content_types.create"),
    ),
  });
}

export async function getContentFieldById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({ field: await getContentField(request.params.id) });
}

export async function patchContentField(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateContentFieldBody }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    field: await editContentFieldDef(
      request.params.id,
      request.body,
      adminAccess(request.adminUser!, "content_types.edit"),
      request.adminUser?.id,
    ),
  });
}

export async function deleteContentFieldById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await removeContentFieldDef(
    request.params.id,
    adminAccess(request.adminUser!, "content_types.destroy"),
  );
  return reply.code(204).send();
}

export async function deactivateContentFieldById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    field: await deactivateContentFieldDef(
      request.params.id,
      adminAccess(request.adminUser!, "content_types.edit"),
    ),
  });
}

// ---- types ----

export async function getContentTypes(
  request: FastifyRequest<{ Querystring: { kind?: ContentTypeKind } & PageRequest }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send(await listContentTypeDefs(request.query.kind, locale, request.query));
}

export async function postContentType(
  request: FastifyRequest<{ Body: CreateContentTypeBody }>,
  reply: FastifyReply,
) {
  return reply.code(201).send({
    contentType: await createContentTypeDef(
      request.body,
      adminAccess(request.adminUser!, "content_types.create"),
    ),
  });
}

export async function getContentTypeById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({ contentType: await getContentType(request.params.id) });
}

export async function patchContentType(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateContentTypeBody }>,
  reply: FastifyReply,
) {
  const contentType = await editContentTypeDef(
    request.params.id,
    request.body,
    adminAccess(request.adminUser!, "content_types.edit"),
  );
  // Relation config is a structural, security-relevant change — audit it.
  if (request.body.config !== undefined) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.ContentTypeConfigUpdate,
        targetType: AuditTargetType.ContentType,
        targetId: contentType.id,
        metadata: { key: contentType.key },
      },
      request.log,
    );
  }
  return reply.code(200).send({ contentType });
}

export async function postTypeField(
  request: FastifyRequest<{ Params: { id: string }; Body: AttachFieldBody }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    contentType: await attachFieldToType(
      request.params.id,
      request.body,
      adminAccess(request.adminUser!, "content_types.edit"),
    ),
  });
}

export async function patchTypeField(
  request: FastifyRequest<{
    Params: { id: string; fieldId: string };
    Body: UpdateAttachedFieldBody;
  }>,
  reply: FastifyReply,
) {
  const { contentType, fieldKey } = await updateFieldOnType(
    request.params.id,
    request.params.fieldId,
    request.body,
    adminAccess(request.adminUser!, "content_types.edit"),
  );
  // Who may read a field, and whether one must be filled in, are the type's rules.
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.ContentTypeConfigUpdate,
      targetType: AuditTargetType.ContentType,
      targetId: contentType.id,
      metadata: {
        key: contentType.key,
        field: fieldKey,
        changed: Object.keys(request.body).sort(),
      },
    },
    request.log,
  );
  return reply.code(200).send({ contentType });
}

export async function deleteTypeField(
  request: FastifyRequest<{ Params: { id: string; fieldId: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await detachFieldFromType(
        request.params.id,
        request.params.fieldId,
        adminAccess(request.adminUser!, "content_types.destroy"),
      ),
    );
}

export async function patchTypeFieldOrder(
  request: FastifyRequest<{ Params: { id: string }; Body: ReorderFieldsBody }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    contentType: await reorderTypeFields(
      request.params.id,
      request.body.fieldIds,
      adminAccess(request.adminUser!, "content_types.edit"),
    ),
  });
}
