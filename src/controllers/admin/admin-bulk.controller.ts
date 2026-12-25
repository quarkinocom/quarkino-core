import { assertListIsTheirs } from "../../services/admin/instance-resources.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { listBulkActions, runBulkAction } from "../../services/admin/bulk.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";

function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    capabilities: admin.capabilities,
    viewer: viewerForAdmin(admin),
    organizationId: admin.organization.id,
  };
}

export async function postBulkAction(
  request: FastifyRequest<{
    Params: { resource: string };
    Body: { action: string; ids: string[]; params?: Record<string, unknown>; dryRun?: boolean };
  }>,
  reply: FastifyReply,
) {
  assertListIsTheirs(request.adminUser!, request.params.resource);
  const result = await runBulkAction(actor(request), request.params.resource, request.body);
  return reply.code(200).send(result);
}

export async function getBulkActions(
  request: FastifyRequest<{ Params: { resource: string } }>,
  reply: FastifyReply,
) {
  assertListIsTheirs(request.adminUser!, request.params.resource);
  const actions = await listBulkActions(
    actor(request),
    request.params.resource,
    await resolveRequestLocale(request),
  );
  return reply.header("cache-control", "private, no-store").code(200).send({ actions });
}
