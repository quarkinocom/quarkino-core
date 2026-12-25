import { assertListIsTheirs } from "../../services/admin/instance-resources.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { SavedViewScope } from "../../generated/prisma/enums.js";
import {
  createSavedView,
  deleteSavedView,
  listSavedViews,
  makeSavedViewDefault,
  updateSavedView,
} from "../../services/admin/saved-view.service.js";
import { listsThrough } from "../../services/admin/saved-view-lists.js";
import type { PageRequest } from "../../utils/pagination.js";

function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    capabilities: admin.capabilities,
    roleIds: admin.roleIds,
    grants: admin.grants,
  };
}

export async function getSavedViews(
  request: FastifyRequest<{
    Querystring: { resource: string; withCounts?: boolean } & PageRequest;
  }>,
  reply: FastifyReply,
) {
  assertListIsTheirs(request.adminUser!, request.query.resource);
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send(
      await listSavedViews(
        actor(request),
        request.query.resource,
        request.query,
        request.query.withCounts ? listsThrough(request.server, request.headers) : undefined,
      ),
    );
}

export async function postSavedView(
  request: FastifyRequest<{
    Body: {
      resource: string;
      name: string;
      query: unknown;
      scope?: SavedViewScope;
      isDefault?: boolean;
    };
  }>,
  reply: FastifyReply,
) {
  assertListIsTheirs(request.adminUser!, request.body.resource);
  const view = await createSavedView(
    actor(request),
    request.body,
    listsThrough(request.server, request.headers),
  );
  return reply.code(201).send(view);
}

export async function patchSavedView(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { name?: string; query?: unknown; scope?: SavedViewScope };
  }>,
  reply: FastifyReply,
) {
  const view = await updateSavedView(
    actor(request),
    request.params.id,
    request.body,
    listsThrough(request.server, request.headers),
  );
  return reply.code(200).send(view);
}

export async function deleteSavedViewById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteSavedView(actor(request), request.params.id);
  return reply.code(204).send();
}

export async function postSavedViewDefault(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const view = await makeSavedViewDefault(actor(request), request.params.id);
  return reply.code(200).send(view);
}
