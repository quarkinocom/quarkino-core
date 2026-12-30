import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createProviderForAdmin,
  deleteProviderForAdmin,
  describeAdapters,
  listProvidersForAdmin,
  updateProviderForAdmin,
  type AutomationProviderInput,
} from "../../services/automation/provider-config.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { getAutomationLimits } from "../../services/automation/settings.js";
import { suggestionQualityByAction } from "../../services/automation/suggestion-quality.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../../services/authz/org-reach.js";

/**
 * One set of vendors serves every organisation's content, so a company's own
 * operator may neither read nor change it, whatever their role there grants.
 */
function onlyForTheInstance(request: FastifyRequest, permission: string): void {
  assertSpeaksForTheInstance(
    adminAccess(request.adminUser!, permission),
    "automation.providers_are_the_instances",
  );
}

function audit(request: FastifyRequest, action: AuditActionValue, id: string, key: string) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.AutomationProvider,
      targetId: id,
      metadata: { key }, // the key only — never a credential
    },
    request.log,
  );
}

export async function getAutomationProviders(
  request: FastifyRequest<{ Querystring: { purpose?: string } }>,
  reply: FastifyReply,
) {
  onlyForTheInstance(request, "settings.list");
  const { purpose } = request.query;
  const [providers, limits, locale] = await Promise.all([
    listProvidersForAdmin(purpose),
    getAutomationLimits(),
    resolveRequestLocale(request),
  ]);
  return reply.send({
    providers,
    adapters: describeAdapters(locale, purpose),
    usageCurrency: limits.usageCurrency,
  });
}

export async function postAutomationProvider(
  request: FastifyRequest<{ Body: AutomationProviderInput }>,
  reply: FastifyReply,
) {
  onlyForTheInstance(request, "settings.create");
  const provider = await createProviderForAdmin(request.body);
  await audit(request, AuditAction.AutomationProviderCreate, provider.id, provider.key);
  return reply.code(201).send({ provider });
}

export async function patchAutomationProvider(
  request: FastifyRequest<{ Params: { id: string }; Body: AutomationProviderInput }>,
  reply: FastifyReply,
) {
  onlyForTheInstance(request, "settings.edit");
  const provider = await updateProviderForAdmin(request.params.id, request.body);
  await audit(request, AuditAction.AutomationProviderUpdate, provider.id, provider.key);
  return reply.send({ provider });
}

export async function deleteAutomationProvider(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  onlyForTheInstance(request, "settings.destroy");
  const [existing] = (await listProvidersForAdmin()).filter((p) => p.id === request.params.id);
  await deleteProviderForAdmin(request.params.id);
  await audit(
    request,
    AuditAction.AutomationProviderDelete,
    request.params.id,
    existing?.key ?? "",
  );
  return reply.code(204).send();
}

export async function getSuggestionQuality(request: FastifyRequest, reply: FastifyReply) {
  onlyForTheInstance(request, "settings.list");
  return reply.send({ actions: await suggestionQualityByAction() });
}
