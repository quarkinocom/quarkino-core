import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createProviderForAdmin,
  deleteProviderForAdmin,
  listProvidersForAdmin,
  updateProviderForAdmin,
  type AutomationProviderInput,
} from "../../services/automation/provider-config.service.js";
import { suggestionQualityByAction } from "../../services/automation/suggestion-quality.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";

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
  return reply.send({ providers: await listProvidersForAdmin(request.query.purpose) });
}

export async function postAutomationProvider(
  request: FastifyRequest<{ Body: AutomationProviderInput }>,
  reply: FastifyReply,
) {
  const provider = await createProviderForAdmin(request.body);
  await audit(request, AuditAction.AutomationProviderCreate, provider.id, provider.key);
  return reply.code(201).send({ provider });
}

export async function patchAutomationProvider(
  request: FastifyRequest<{ Params: { id: string }; Body: AutomationProviderInput }>,
  reply: FastifyReply,
) {
  const provider = await updateProviderForAdmin(request.params.id, request.body);
  await audit(request, AuditAction.AutomationProviderUpdate, provider.id, provider.key);
  return reply.send({ provider });
}

export async function deleteAutomationProvider(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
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

export async function getSuggestionQuality(_request: FastifyRequest, reply: FastifyReply) {
  return reply.send({ actions: await suggestionQualityByAction() });
}
