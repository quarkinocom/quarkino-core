import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import {
  createServiceClient,
  getServiceClient,
  issueKey,
  listServiceClients,
  revokeKey,
  updateServiceClient,
  type CreateServiceClientInput,
  type IssueKeyInput,
  type UpdateServiceClientInput,
} from "../../services/clients/service-clients.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

/**
 * Service clients at the desk (M81 T81.13).
 *
 * Every write is audited, and every entry names a key by its prefix: the
 * metadata below is built from the view of a key, which has no secret in it.
 */

export async function getServiceClients(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await listServiceClients(request.query, await resolveRequestLocale(request)));
}

export async function getServiceClientById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getServiceClient(request.params.id));
}

export async function postServiceClient(
  request: FastifyRequest<{ Body: CreateServiceClientInput }>,
  reply: FastifyReply,
) {
  const result = await createServiceClient(request.body, request.adminUser!.id);
  const client = result.serviceClient;
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.ServiceClientCreated,
      targetType: AuditTargetType.ServiceClient,
      targetId: client.id,
      metadata: {
        key: client.key,
        scopes: client.scopes,
        allowedIps: client.allowedIps,
        ratePerMinute: client.ratePerMinute,
      },
    },
    request.log,
  );
  return reply.code(201).send(result);
}

export async function patchServiceClient(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateServiceClientInput }>,
  reply: FastifyReply,
) {
  const { changed, ...result } = await updateServiceClient(request.params.id, request.body);
  const client = result.serviceClient;
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.ServiceClientUpdated,
      targetType: AuditTargetType.ServiceClient,
      targetId: client.id,
      // What the client is after the change, for the fields that say what it
      // may do: an entry that read "scopes changed" would not say to what.
      metadata: {
        key: client.key,
        changed,
        status: client.status,
        scopes: client.scopes,
        allowedIps: client.allowedIps,
        ratePerMinute: client.ratePerMinute,
      },
    },
    request.log,
  );
  return reply.code(200).send(result);
}

export async function postServiceClientKey(
  request: FastifyRequest<{ Params: { id: string }; Body: IssueKeyInput }>,
  reply: FastifyReply,
) {
  const result = await issueKey(request.params.id, request.body);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.ServiceClientKeyIssued,
      targetType: AuditTargetType.ServiceClient,
      targetId: request.params.id,
      // 🔒 The view of the key, never `result.key`.
      metadata: {
        keyId: result.serviceClientKey.id,
        keyPrefix: result.serviceClientKey.prefix,
        label: result.serviceClientKey.label,
        expiresAt: result.serviceClientKey.expiresAt,
      },
    },
    request.log,
  );
  // The one response a secret is in. Nothing between here and the operator
  // may keep a copy.
  return reply.header("cache-control", "no-store").code(201).send(result);
}

export async function deleteServiceClientKey(
  request: FastifyRequest<{ Params: { id: string; keyId: string } }>,
  reply: FastifyReply,
) {
  const { revoked, ...result } = await revokeKey(request.params.id, request.params.keyId);
  // Asked again for a key already revoked, nothing happened and nothing is recorded.
  if (revoked) {
    await recordAudit(
      {
        actorId: request.adminUser!.id,
        action: AuditAction.ServiceClientKeyRevoked,
        targetType: AuditTargetType.ServiceClient,
        targetId: request.params.id,
        metadata: {
          keyId: result.serviceClientKey.id,
          keyPrefix: result.serviceClientKey.prefix,
        },
      },
      request.log,
    );
  }
  return reply.code(200).send(result);
}
