import { copyRowToEntry } from "../../services/content/layout/row-copy.service.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  arrangeEntryBlocks,
  createEntryRow,
  deleteEntryRow,
  listEntryRows,
  reorderEntryRows,
  reshapeEntryRow,
} from "../../services/content/layout/layout-admin.service.js";

/**
 * Every handler below builds its access from the VERIFIED admin and from its
 * OWN route permission (#966). The permission differs per route — a read and a
 * delete on the same page can have different organisation reach — so a shared
 * constant here would be the same silent widening this fixed.
 */
export async function getRows(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const access = adminAccess(request.adminUser!, "content_types.view");
  return reply.code(200).send(await listEntryRows(request.params.id, access));
}

export async function patchRowOrder(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { rowIds: string[]; parentBlockId?: string | null; expectedVersion: string };
  }>,
  reply: FastifyReply,
) {
  const layout = await reorderEntryRows(
    request.params.id,
    request.body.rowIds,
    request.body.expectedVersion,
    adminAccess(request.adminUser!, "content_types.edit"),
    request.body.parentBlockId ?? null,
  );
  return reply.code(200).send(layout);
}

export async function patchBlockArrangement(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { columns: { columnId: string; blockIds: string[] }[]; expectedVersion: string };
  }>,
  reply: FastifyReply,
) {
  const layout = await arrangeEntryBlocks(
    request.params.id,
    request.body.columns,
    request.body.expectedVersion,
    adminAccess(request.adminUser!, "content_types.edit"),
  );
  return reply.code(200).send(layout);
}

export async function postRow(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { shape: string; parentBlockId?: string };
  }>,
  reply: FastifyReply,
) {
  const row = await createEntryRow(
    request.params.id,
    request.body.shape,
    adminAccess(request.adminUser!, "content_types.create"),
    request.body.parentBlockId,
  );
  return reply.code(201).send({ row });
}

export async function patchRow(
  request: FastifyRequest<{ Params: { id: string; rowId: string }; Body: { shape: string } }>,
  reply: FastifyReply,
) {
  const row = await reshapeEntryRow(
    request.params.id,
    request.params.rowId,
    request.body.shape,
    adminAccess(request.adminUser!, "content_types.edit"),
  );
  return reply.code(200).send({ row });
}

export async function deleteRow(
  request: FastifyRequest<{
    Params: { id: string; rowId: string };
    Querystring: { force?: boolean };
  }>,
  reply: FastifyReply,
) {
  await deleteEntryRow(
    request.params.id,
    request.params.rowId,
    adminAccess(request.adminUser!, "content_types.destroy"),
    { force: request.query.force === true },
  );
  return reply.code(204).send();
}

/**
 * Copy a row from another page into this one (M52 T52.9).
 *
 * The acting organisation and the viewer both travel with the actor: an entry
 * is organisation-scoped AND per-entry restricted, and a copy can fail either
 * rule on either side. Read from the verified admin rather than from the
 * request, which is what stops the narrowing being client input.
 */
export async function postRowCopy(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { sourceRowId: string; version: string; position?: number; targetBlockId?: string };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const result = await copyRowToEntry(request.params.id, request.body, {
    id: admin.id,
    organizationId: admin.organization?.id ?? ROOT_ORGANIZATION_ID,
    orgScope: orgScopeFor(admin.grants, "content_types.edit"),
    viewer: viewerForAdmin(admin),
  });
  return reply.code(201).send(result);
}
