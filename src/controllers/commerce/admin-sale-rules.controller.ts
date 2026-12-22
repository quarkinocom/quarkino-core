import type { FastifyReply, FastifyRequest } from "fastify";
import { NO_CAPABILITIES } from "../../services/authz/capabilities.js";
import {
  getSaleRulesForAdmin,
  previewSaleRulesForAdmin,
  saveSaleRulesForAdmin,
  type SaleRulesActor,
  type SaveSaleRulesBody,
} from "../../services/commerce/sale-rules/admin.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { notifySaleRulesChanged } from "../../services/commerce/sale-rules/sale-rules-notify.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import { adminAccess } from "../../services/authz/admin-access.js";

/**
 * The admin sale-rules endpoints (M29 T29.4). Authorization is deliberately NOT
 * a single route-level capability: each panel declares its own, so the service
 * hands back only the panels this admin may see and rejects a write into any
 * other (403). One blanket guard would either lock out a fulfillment admin who
 * legitimately owns the shipping rules, or hand a support admin the tax rates.
 */

/** The acting admin as the rules layer needs them: role, locale, organisation. */
async function actorOf(request: FastifyRequest): Promise<SaleRulesActor> {
  return {
    capabilities: request.adminUser?.capabilities ?? NO_CAPABILITIES,
    locale: await resolveRequestLocale(request),
    organizationId: request.adminUser?.organization.id ?? ROOT_ORGANIZATION_ID,
  };
}

type TypeParams = { key: string };

export async function getSaleRules(
  request: FastifyRequest<{ Params: TypeParams }>,
  reply: FastifyReply,
) {
  const view = await getSaleRulesForAdmin(request.params.key, await actorOf(request));
  // The descriptor depends on feature flags + capabilities, both of which can
  // change under the client — never let a proxy hand back a stale form.
  return reply.header("Cache-Control", "no-store").code(200).send(view);
}

export async function putSaleRules(
  request: FastifyRequest<{ Params: TypeParams; Body: SaveSaleRulesBody }>,
  reply: FastifyReply,
) {
  const { view, changes, typeId } = await saveSaleRulesForAdmin(
    request.params.key,
    request.body,
    await actorOf(request),
    adminAccess(request.adminUser!, "content_types.edit"),
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.SaleRulesUpdate,
      targetType: AuditTargetType.ContentType,
      // F-606: the type's id, as its own config audit records it, so one record's
      // history is in one place.
      targetId: typeId,
      // Only the changed keys travel — never the whole rule set, and never a
      // redacted field's value (it can't reach `changes`, being unwritable here).
      metadata: {
        changes: changes.map((c) => ({ key: c.key, panel: c.panel, from: c.from, to: c.to })),
      },
    },
    request.log,
  );
  // Opt-in ops alert (T29.18c) — who changed which panel; fire-and-forget so a
  // slow channel can't touch the save. Redacted (key names only, no values).
  await notifySaleRulesChanged({
    typeKey: request.params.key,
    actor: request.adminUser?.email ?? request.user.userId,
    changes,
  });
  return reply.code(200).send(view);
}

export async function postSaleRulesPreview(
  request: FastifyRequest<{ Params: TypeParams; Body: SaveSaleRulesBody }>,
  reply: FastifyReply,
) {
  const preview = await previewSaleRulesForAdmin(
    request.params.key,
    request.body,
    await actorOf(request),
  );
  return reply.header("Cache-Control", "no-store").code(200).send(preview);
}
