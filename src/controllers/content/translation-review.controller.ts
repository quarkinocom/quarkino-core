import type { FastifyReply, FastifyRequest } from "fastify";
import {
  approveTranslation,
  rejectTranslation,
  reviewDetail,
  reviewQueue,
} from "../../services/content/translation-review.service.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";

/**
 * The translation-review surface (M61 T61.7). Queue, sheet, and the two verbs
 * — approve carries the supervisory grant AC 6 separates from requesting.
 */

/** The operator's own organisation, never a parameter, and who they are (F-046). */
const orgOf = (request: FastifyRequest) => ({
  organizationId: request.adminUser!.organization.id,
  viewer: viewerForAdmin(request.adminUser!),
});

export async function getReviewQueue(
  request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(
    await reviewQueue({
      ...orgOf(request),
      page: request.query.page,
      pageSize: request.query.pageSize,
    }),
  );
}

export async function getReviewDetail(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await reviewDetail(request.params.id, orgOf(request)));
}

export async function postReviewApprove(
  request: FastifyRequest<{ Params: { id: string }; Body?: { version?: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await approveTranslation(
        request.params.id,
        request.adminUser!.id,
        orgOf(request),
        request.body?.version,
      ),
    );
}

export async function postReviewReject(
  request: FastifyRequest<{ Params: { id: string }; Body?: { reason?: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await rejectTranslation(
        request.params.id,
        request.adminUser!.id,
        orgOf(request),
        request.body?.reason,
      ),
    );
}
