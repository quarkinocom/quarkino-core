import type { FastifyReply, FastifyRequest } from "fastify";
import {
  listMemoryUnits,
  memorySavings,
} from "../../services/content/translation-memory.service.js";

/** The translation-memory reads (M61 T61.1). Two GETs; the memory has no write surface. */

export async function getMemoryUnits(
  request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(
    await listMemoryUnits({
      // The operator's own organisation, never a parameter (AC 7): a tenant
      // reads its own memory, and there is no query key to read another's.
      organizationId: request.adminUser!.organization.id,
      page: request.query.page,
      pageSize: request.query.pageSize,
    }),
  );
}

export async function getMemorySavings(
  request: FastifyRequest<{ Querystring: { days?: number } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await memorySavings(request.query.days ?? 30, request.adminUser!.organization.id));
}
