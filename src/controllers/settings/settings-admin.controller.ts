import type { FastifyReply, FastifyRequest } from "fastify";
import { NO_CAPABILITIES } from "../../services/authz/capabilities.js";
import {
  createSettingForAdmin,
  deleteSettingForAdmin,
  getSettingForAdmin,
  clearSettingOverrideForAdmin,
  listSettingsForAdmin,
  updateSettingForAdmin,
  type CreateSettingBody,
  type UpdateSettingBody,
} from "../../services/settings/settings.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { PageRequest } from "../../utils/pagination.js";

export async function getSettings(
  request: FastifyRequest<{ Querystring: { group?: string } & PageRequest }>,
  reply: FastifyReply,
) {
  const adminRole = request.adminUser?.capabilities ?? NO_CAPABILITIES;
  const locale = await resolveRequestLocale(request);
  return reply
    .code(200)
    .send(
      await listSettingsForAdmin(
        adminRole,
        request.query.group,
        locale,
        request.query,
        request.adminUser?.organization,
      ),
    );
}

export async function getSetting(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  const adminRole = request.adminUser?.capabilities ?? NO_CAPABILITIES;
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send({
    setting: await getSettingForAdmin(
      request.params.key,
      adminRole,
      locale,
      request.adminUser?.organization,
    ),
  });
}

function auditSetting(request: FastifyRequest, action: AuditActionValue, key: string) {
  return recordAudit(
    { actorId: request.user.userId, action, targetType: AuditTargetType.Setting, targetId: key },
    request.log,
  );
}

export async function postSetting(
  request: FastifyRequest<{ Body: CreateSettingBody }>,
  reply: FastifyReply,
) {
  const adminRole = request.adminUser?.capabilities ?? NO_CAPABILITIES;
  const setting = await createSettingForAdmin(
    request.body,
    adminRole,
    request.adminUser?.organization,
  );
  await auditSetting(request, AuditAction.SettingCreate, setting.key);
  return reply.code(201).send({ setting });
}

export async function patchSetting(
  request: FastifyRequest<{ Params: { key: string }; Body: UpdateSettingBody }>,
  reply: FastifyReply,
) {
  const adminRole = request.adminUser?.capabilities ?? NO_CAPABILITIES;
  const setting = await updateSettingForAdmin(
    request.params.key,
    request.body,
    adminRole,
    request.adminUser?.organization,
  );
  // A tenant answering a key differently is not the same act as the instance
  // changing its mind, and the log has to be able to tell them apart.
  const inOrganization = request.adminUser?.organization && !request.adminUser.organization.isRoot;
  await auditSetting(
    request,
    inOrganization ? AuditAction.SettingOverride : AuditAction.SettingUpdate,
    request.params.key,
  );
  return reply.code(200).send({ setting });
}

export async function deleteSettingHandler(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  const adminRole = request.adminUser?.capabilities ?? NO_CAPABILITIES;
  await deleteSettingForAdmin(request.params.key, adminRole, request.adminUser?.organization);
  await auditSetting(request, AuditAction.SettingDelete, request.params.key);
  return reply.code(204).send();
}

/**
 * `DELETE /admin/settings/:key/override` — drop this organisation's answer (#153).
 *
 * Its own act rather than "write the instance's current value back": those two
 * are different, and only one of them keeps following the instance afterwards.
 */
export async function deleteSettingOverride(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  const adminRole = request.adminUser?.capabilities ?? NO_CAPABILITIES;
  const setting = await clearSettingOverrideForAdmin(
    request.params.key,
    adminRole,
    request.adminUser?.organization,
  );
  await auditSetting(request, AuditAction.SettingOverrideClear, request.params.key);
  return reply.code(200).send({ setting });
}
