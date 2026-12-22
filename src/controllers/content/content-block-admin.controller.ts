import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  addBlockToEntry,
  removeEntryBlock,
  reorderEntryBlocks,
  updateEntryBlock,
} from "../../services/content/entry-block-admin.service.js";
import { getIncomingReferences } from "../../services/content/reference.service.js";

/**
 * The visibility bounds arrive as ISO strings and are stored as instants
 * (M63 T63.3, #475).
 *
 * Converted at the transport boundary and nowhere else. A service that took
 * either a string or a Date would need to know which, and the day it guessed
 * wrong the block would be scheduled at the epoch.
 *
 * `undefined` and `null` are kept apart the whole way down: omitted leaves a
 * bound alone, `null` clears it.
 */
interface BlockVisibilityBody {
  requiresEntitlement?: string | null;
  visibleFrom?: string | null;
  visibleUntil?: string | null;
}

function toVisibility(body: BlockVisibilityBody) {
  const at = (raw: string | null | undefined) =>
    raw === undefined ? undefined : raw === null ? null : new Date(raw);
  return {
    ...(body.requiresEntitlement === undefined
      ? {}
      : { requiresEntitlement: body.requiresEntitlement }),
    ...(body.visibleFrom === undefined ? {} : { visibleFrom: at(body.visibleFrom) }),
    ...(body.visibleUntil === undefined ? {} : { visibleUntil: at(body.visibleUntil) }),
  };
}

export async function postBlock(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { blockTypeId: string; data: Record<string, unknown> } & BlockVisibilityBody;
  }>,
  reply: FastifyReply,
) {
  const { requiresEntitlement: _r, visibleFrom: _f, visibleUntil: _u, ...rest } = request.body;
  const entry = await addBlockToEntry(
    request.params.id,
    { ...rest, ...toVisibility(request.body) },
    adminAccess(request.adminUser!, "content.*.edit"),
    request.adminUser!.id,
  );
  return reply.code(200).send({ entry });
}

export async function patchBlock(
  request: FastifyRequest<{
    Params: { id: string; blockId: string };
    Body: { data: Record<string, unknown> } & BlockVisibilityBody;
  }>,
  reply: FastifyReply,
) {
  const entry = await updateEntryBlock(
    request.params.id,
    request.params.blockId,
    { data: request.body.data, ...toVisibility(request.body) },
    adminAccess(request.adminUser!, "content.*.edit"),
    request.adminUser!.id,
  );
  return reply.code(200).send({ entry });
}

export async function deleteBlock(
  request: FastifyRequest<{
    Params: { id: string; blockId: string };
    Querystring: { force?: boolean };
  }>,
  reply: FastifyReply,
) {
  const entry = await removeEntryBlock(
    request.params.id,
    request.params.blockId,
    adminAccess(request.adminUser!, "content.*.destroy"),
    { force: request.query.force === true },
    request.adminUser!.id,
  );
  return reply.code(200).send({ entry });
}

export async function patchBlockOrder(
  request: FastifyRequest<{ Params: { id: string }; Body: { blockIds: string[] } }>,
  reply: FastifyReply,
) {
  const entry = await reorderEntryBlocks(
    request.params.id,
    request.body.blockIds,
    adminAccess(request.adminUser!, "content.*.edit"),
    request.adminUser!.id,
  );
  return reply.code(200).send({ entry });
}

export async function getIncomingRefs(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const references = await getIncomingReferences(
    request.params.id,
    adminAccess(request.adminUser!, "content.*.view"),
  );
  return reply.code(200).send({ references });
}
