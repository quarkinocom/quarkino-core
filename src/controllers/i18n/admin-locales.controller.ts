import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../../services/authz/org-reach.js";
import {
  defaultLocaleImpact,
  listLocalesForAdmin,
  updateLocalesForAdmin,
  type UpdateLocalesInput,
} from "../../services/i18n/locale-admin.service.js";

/**
 * The instance's languages (D-012 D). `locales:manage` is asked by the route;
 * here, that the caller speaks for the instance: an operator acting inside
 * one organisation may hold the capability there, and the languages are every
 * organisation's.
 */
function forTheInstance(request: FastifyRequest): void {
  assertSpeaksForTheInstance(
    adminAccess(request.adminUser!, "locales:manage"),
    "locale.instance_only",
  );
}

export async function getLocales(request: FastifyRequest, reply: FastifyReply) {
  forTheInstance(request);
  return reply.code(200).send(await listLocalesForAdmin());
}

export async function putLocales(
  request: FastifyRequest<{ Body: UpdateLocalesInput }>,
  reply: FastifyReply,
) {
  forTheInstance(request);
  const { view, changed } = await updateLocalesForAdmin(request.body);
  // One row per setting the write changed, as the settings PATCH writes, so
  // the log reads the same whichever door changed the languages.
  for (const key of changed) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.SettingUpdate,
        targetType: AuditTargetType.Setting,
        targetId: key,
        metadata: { via: "locales", enabled: view.enabled.join(","), default: view.default },
      },
      request.log,
    );
  }
  return reply.code(200).send(view);
}

export async function getLocaleImpact(
  request: FastifyRequest<{ Querystring: { default: string } }>,
  reply: FastifyReply,
) {
  forTheInstance(request);
  return reply.code(200).send(await defaultLocaleImpact(request.query.default));
}
