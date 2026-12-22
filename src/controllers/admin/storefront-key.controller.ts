import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import {
  createStorefrontKey,
  listStorefrontKeys,
  revokeStorefrontKey,
} from "../../services/organization/storefront-key.service.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * An organisation's storefront keys (#1106): list, issue, revoke.
 *
 * Each route asks `assertMayAdministerOrganization` in its `preHandler`, as
 * every route under `/organizations/:id` does: the permission gate answers "may
 * you edit organisations" about the organisation the caller ACTS in, and the
 * path names another one. These handlers run after it, so they read the path
 * organisation as one the caller administers.
 */

export async function getStorefrontKeys(
  request: FastifyRequest<{ Params: { id: string }; Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listStorefrontKeys(request.params.id, request.query));
}

export async function postStorefrontKey(
  request: FastifyRequest<{ Params: { id: string }; Body: { label: string } }>,
  reply: FastifyReply,
) {
  const result = await createStorefrontKey(request.params.id, request.body.label);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.StorefrontKeyCreate,
      targetType: AuditTargetType.Organization,
      targetId: request.params.id,
      metadata: { storefrontKeyId: result.storefrontKey.id, label: result.storefrontKey.label },
    },
    request.log,
  );
  return reply.code(201).send(result);
}

export async function deleteStorefrontKey(
  request: FastifyRequest<{ Params: { id: string; keyId: string } }>,
  reply: FastifyReply,
) {
  const { revoked, ...result } = await revokeStorefrontKey(request.params.id, request.params.keyId);
  // Asked again for a key already revoked, nothing happened and nothing is
  // recorded: the log must not show two people closing one door (F-310).
  if (revoked) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.StorefrontKeyRevoke,
        targetType: AuditTargetType.Organization,
        targetId: request.params.id,
        metadata: { storefrontKeyId: result.storefrontKey.id },
      },
      request.log,
    );
  }
  return reply.code(200).send(result);
}
