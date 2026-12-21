import type { FastifyReply, FastifyRequest } from "fastify";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import {
  createSpecFormForAdmin,
  createSpecGroupForAdmin,
  createSpecKeyForAdmin,
  deleteSpecFormForAdmin,
  deleteSpecGroupForAdmin,
  deleteSpecKeyForAdmin,
  getSpecFormForAdmin,
  listSpecFormsForAdmin,
  reorderSpecGroupsForAdmin,
  reorderSpecKeysForAdmin,
  translateSpecFormForAdmin,
  translateSpecGroupForAdmin,
  translateSpecKeyForAdmin,
  updateSpecFormForAdmin,
  updateSpecGroupForAdmin,
  updateSpecKeyForAdmin,
  type GroupInput,
  type KeyInput,
  type SpecFormTranslationInput,
  type SpecGroupTranslationInput,
  type SpecKeyTranslationInput,
} from "../../services/spec/spec-admin.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import type { PageRequest } from "../../utils/pagination.js";
import { adminAccess } from "../../services/authz/admin-access.js";

function audit(
  request: FastifyRequest,
  action: AuditActionValue,
  targetType: string,
  id: string,
  metadata?: Record<string, string>,
) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType,
      targetId: id,
      ...(metadata ? { metadata } : {}),
    },
    request.log,
  );
}

interface FormBody {
  key?: string;
  name?: string;
  description?: string | null;
  isActive?: boolean;
}
type Id = { id: string };
type GroupId = { id: string; groupId: string };
type KeyId = { id: string; groupId: string; keyId: string };
type Reorder = { orderedIds: string[] };

// --- forms -----------------------------------------------------------------

export async function getSpecForms(
  request: FastifyRequest<{ Querystring: PageRequest & { label?: string } }>,
  reply: FastifyReply,
) {
  const query = await withLabelFilter(request.query, "specs", request.adminUser!.id);
  return reply.code(200).send(await listSpecFormsForAdmin(query));
}

export async function getSpecForm(request: FastifyRequest<{ Params: Id }>, reply: FastifyReply) {
  const form = await getSpecFormForAdmin(request.params.id);
  const labels = await labelsVisibleOn(request.adminUser!.id, "specs", request.params.id);
  return reply.code(200).send({ form, labels });
}

export async function postSpecForm(
  request: FastifyRequest<{ Body: FormBody & { key: string; name: string } }>,
  reply: FastifyReply,
) {
  const form = await createSpecFormForAdmin(
    request.body,
    adminAccess(request.adminUser!, "specs.create"),
  );
  await audit(request, AuditAction.SpecFormCreate, AuditTargetType.SpecForm, form.id);
  return reply.code(201).send({ form });
}

export async function patchSpecForm(
  request: FastifyRequest<{ Params: Id; Body: FormBody }>,
  reply: FastifyReply,
) {
  const form = await updateSpecFormForAdmin(
    request.params.id,
    request.body,
    adminAccess(request.adminUser!, "specs.edit"),
  );
  await audit(request, AuditAction.SpecFormUpdate, AuditTargetType.SpecForm, form.id);
  return reply.code(200).send({ form });
}

export async function deleteSpecFormHandler(
  request: FastifyRequest<{ Params: Id }>,
  reply: FastifyReply,
) {
  await deleteSpecFormForAdmin(request.params.id, adminAccess(request.adminUser!, "specs.destroy"));
  await audit(request, AuditAction.SpecFormDelete, AuditTargetType.SpecForm, request.params.id);
  return reply.code(204).send();
}

// --- groups ----------------------------------------------------------------

export async function postSpecGroup(
  request: FastifyRequest<{ Params: Id; Body: GroupInput & { name: string } }>,
  reply: FastifyReply,
) {
  const group = await createSpecGroupForAdmin(
    request.params.id,
    request.body,
    adminAccess(request.adminUser!, "specs.create"),
  );
  await audit(request, AuditAction.SpecGroupCreate, AuditTargetType.SpecGroup, group.id, {
    formId: request.params.id,
  });
  return reply.code(201).send({ group });
}

export async function patchSpecGroup(
  request: FastifyRequest<{ Params: GroupId; Body: GroupInput }>,
  reply: FastifyReply,
) {
  const group = await updateSpecGroupForAdmin(
    request.params.id,
    request.params.groupId,
    request.body,
    adminAccess(request.adminUser!, "specs.edit"),
  );
  await audit(request, AuditAction.SpecGroupUpdate, AuditTargetType.SpecGroup, group.id, {
    formId: request.params.id,
  });
  return reply.code(200).send({ group });
}

export async function deleteSpecGroupHandler(
  request: FastifyRequest<{ Params: GroupId }>,
  reply: FastifyReply,
) {
  await deleteSpecGroupForAdmin(
    request.params.id,
    request.params.groupId,
    adminAccess(request.adminUser!, "specs.destroy"),
  );
  await audit(
    request,
    AuditAction.SpecGroupDelete,
    AuditTargetType.SpecGroup,
    request.params.groupId,
    { formId: request.params.id },
  );
  return reply.code(204).send();
}

export async function patchReorderSpecGroups(
  request: FastifyRequest<{ Params: Id; Body: Reorder }>,
  reply: FastifyReply,
) {
  const form = await reorderSpecGroupsForAdmin(
    request.params.id,
    request.body.orderedIds,
    adminAccess(request.adminUser!, "specs.edit"),
  );
  await audit(request, AuditAction.SpecGroupReorder, AuditTargetType.SpecForm, request.params.id);
  return reply.code(200).send({ form });
}

// --- keys ------------------------------------------------------------------

export async function postSpecKey(
  request: FastifyRequest<{ Params: GroupId; Body: KeyInput & { key: string; label: string } }>,
  reply: FastifyReply,
) {
  // `type` is required by the route schema (enforced at runtime), so it's present.
  const key = await createSpecKeyForAdmin(
    request.params.id,
    request.params.groupId,
    {
      ...request.body,
      type: request.body.type!,
    },
    adminAccess(request.adminUser!, "specs.create"),
  );
  await audit(request, AuditAction.SpecKeyCreate, AuditTargetType.SpecKey, key.id, {
    groupId: request.params.groupId,
  });
  return reply.code(201).send({ key });
}

export async function patchSpecKey(
  request: FastifyRequest<{ Params: KeyId; Body: KeyInput }>,
  reply: FastifyReply,
) {
  const key = await updateSpecKeyForAdmin(
    request.params.id,
    request.params.groupId,
    request.params.keyId,
    request.body,
    adminAccess(request.adminUser!, "specs.edit"),
  );
  await audit(request, AuditAction.SpecKeyUpdate, AuditTargetType.SpecKey, key.id, {
    groupId: request.params.groupId,
  });
  return reply.code(200).send({ key });
}

export async function deleteSpecKeyHandler(
  request: FastifyRequest<{ Params: KeyId }>,
  reply: FastifyReply,
) {
  await deleteSpecKeyForAdmin(
    request.params.id,
    request.params.groupId,
    request.params.keyId,
    adminAccess(request.adminUser!, "specs.destroy"),
  );
  await audit(request, AuditAction.SpecKeyDelete, AuditTargetType.SpecKey, request.params.keyId, {
    groupId: request.params.groupId,
  });
  return reply.code(204).send();
}

export async function patchReorderSpecKeys(
  request: FastifyRequest<{ Params: GroupId; Body: Reorder }>,
  reply: FastifyReply,
) {
  const group = await reorderSpecKeysForAdmin(
    request.params.id,
    request.params.groupId,
    request.body.orderedIds,
    adminAccess(request.adminUser!, "specs.edit"),
  );
  await audit(
    request,
    AuditAction.SpecKeyReorder,
    AuditTargetType.SpecGroup,
    request.params.groupId,
  );
  return reply.code(200).send({ group });
}

// --- translations (M28 T28.7) ----------------------------------------------

export async function putSpecFormTranslation(
  request: FastifyRequest<{
    Params: { id: string; locale: string };
    Body: SpecFormTranslationInput;
  }>,
  reply: FastifyReply,
) {
  const form = await translateSpecFormForAdmin(
    request.params.id,
    request.params.locale,
    request.body,
    adminAccess(request.adminUser!, "specs.edit"),
  );
  await audit(request, AuditAction.SpecFormUpdate, AuditTargetType.SpecForm, form.id, {
    locale: request.params.locale,
  });
  return reply.code(200).send({ form });
}

export async function putSpecGroupTranslation(
  request: FastifyRequest<{
    Params: { id: string; groupId: string; locale: string };
    Body: SpecGroupTranslationInput;
  }>,
  reply: FastifyReply,
) {
  const group = await translateSpecGroupForAdmin(
    request.params.id,
    request.params.groupId,
    request.params.locale,
    request.body,
    adminAccess(request.adminUser!, "specs.edit"),
  );
  await audit(request, AuditAction.SpecGroupUpdate, AuditTargetType.SpecGroup, group.id, {
    formId: request.params.id,
    locale: request.params.locale,
  });
  return reply.code(200).send({ group });
}

export async function putSpecKeyTranslation(
  request: FastifyRequest<{
    Params: { id: string; groupId: string; keyId: string; locale: string };
    Body: SpecKeyTranslationInput;
  }>,
  reply: FastifyReply,
) {
  const key = await translateSpecKeyForAdmin(
    request.params.id,
    request.params.groupId,
    request.params.keyId,
    request.params.locale,
    request.body,
    adminAccess(request.adminUser!, "specs.edit"),
  );
  await audit(request, AuditAction.SpecKeyUpdate, AuditTargetType.SpecKey, key.id, {
    groupId: request.params.groupId,
    locale: request.params.locale,
  });
  return reply.code(200).send({ key });
}
