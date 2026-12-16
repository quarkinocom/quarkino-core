import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createCaseForUser,
  getUserCase,
  listUserCases,
  submitCaseForUser,
  trackCase,
  updateCaseDataForUser,
} from "../../services/case/case.service.js";
import type { PageRequest } from "../../utils/pagination.js";

function actor(request: FastifyRequest) {
  return { id: request.user.userId };
}

export async function postCase(
  request: FastifyRequest<{
    Body: { type: string; slug: string; data?: unknown; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const created = await createCaseForUser(actor(request), request.body);
  return reply.code(201).send(created);
}

export async function patchCaseData(
  request: FastifyRequest<{ Params: { id: string }; Body: { data: unknown } }>,
  reply: FastifyReply,
) {
  const updated = await updateCaseDataForUser(actor(request), request.params.id, request.body.data);
  return reply.code(200).send(updated);
}

export async function postSubmitCase(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const updated = await submitCaseForUser(actor(request), request.params.id);
  return reply.code(200).send(updated);
}

export async function getCases(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send(await listUserCases(actor(request), request.query));
}

export async function getCaseById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const detail = await getUserCase(actor(request), request.params.id);
  return reply.header("cache-control", "private, no-store").code(200).send(detail);
}

export async function postTrackCase(
  request: FastifyRequest<{ Body: { trackingCode: string; email: string } }>,
  reply: FastifyReply,
) {
  const result = await trackCase(request.body);
  return reply.header("cache-control", "private, no-store").code(200).send(result);
}
