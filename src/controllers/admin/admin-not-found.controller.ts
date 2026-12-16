import type { FastifyReply, FastifyRequest } from "fastify";
import {
  dismissNotFoundPath,
  listNotFoundPaths,
  restoreNotFoundPath,
  type NotFoundListQuery,
} from "../../services/seo/not-found.service.js";

/** The operator queue of collected broken URLs (M47 T47.1a). */
function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return { id: admin.id, capabilities: admin.capabilities };
}

export async function getNotFoundPaths(
  request: FastifyRequest<{ Querystring: NotFoundListQuery }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listNotFoundPaths(request.query));
}

export async function postNotFoundDismiss(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await dismissNotFoundPath(actor(request), request.params.id));
}

export async function postNotFoundRestore(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await restoreNotFoundPath(actor(request), request.params.id));
}
