import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createGlossaryTerm,
  deleteGlossaryTerm,
  importGlossaryTerms,
  listGlossaryTerms,
  updateGlossaryTerm,
} from "../../services/content/glossary.service.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";

/** The glossary's admin surface (M61 T61.2). Always the operator's own organisation (AC 6). */

const actorOf = (request: FastifyRequest): string | null => request.adminUser?.id ?? null;

const orgOf = (request: FastifyRequest): string =>
  request.adminUser?.organization.id ?? ROOT_ORGANIZATION_ID;

export async function getGlossaryTerms(
  request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(
    await listGlossaryTerms({
      organizationId: orgOf(request),
      page: request.query.page,
      pageSize: request.query.pageSize,
    }),
  );
}

export async function postGlossaryTerm(
  request: FastifyRequest<{ Body: { term: string; targets?: Record<string, string> } }>,
  reply: FastifyReply,
) {
  const term = await createGlossaryTerm({
    organizationId: orgOf(request),
    actorId: actorOf(request),
    term: request.body.term,
    targets: request.body.targets,
  });
  return reply.code(201).send({ term });
}

export async function patchGlossaryTerm(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { term?: string; targets?: Record<string, string> };
  }>,
  reply: FastifyReply,
) {
  const term = await updateGlossaryTerm(
    request.params.id,
    request.body,
    orgOf(request),
    actorOf(request),
  );
  return reply.code(200).send({ term });
}

export async function deleteGlossaryTermById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteGlossaryTerm(request.params.id, orgOf(request), actorOf(request));
  return reply.code(204).send();
}

export async function postGlossaryImport(
  request: FastifyRequest<{
    Body: { rows: { term: string; targets?: Record<string, string> }[] };
  }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await importGlossaryTerms({
        organizationId: orgOf(request),
        actorId: actorOf(request),
        rows: request.body.rows,
      }),
    );
}
