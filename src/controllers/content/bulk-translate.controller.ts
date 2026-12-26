import type { FastifyReply, FastifyRequest } from "fastify";
import { publishAccess } from "../../services/authz/admin-access.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";
import {
  estimateBulkTranslation,
  readBulkTranslationRun,
  startBulkTranslation,
  type BulkTranslateInput,
} from "../../services/content/bulk-translate.service.js";

/**
 * The bulk-translation surface (M61 T61.6). Estimate, start, read — in that
 * order, because the order is the design: the cost is said before it is spent.
 */

/** The operator's own organisation and visibility — never a parameter. */
function accessFor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return {
    organizationId: admin.organization.id,
    viewer: viewerForAdmin(admin),
    publish: publishAccess(admin),
  };
}

export async function postBulkTranslateEstimate(
  request: FastifyRequest<{ Body: BulkTranslateInput }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await estimateBulkTranslation(request.body, accessFor(request)));
}

export async function postBulkTranslateStart(
  request: FastifyRequest<{ Body: BulkTranslateInput }>,
  reply: FastifyReply,
) {
  return reply
    .code(202)
    .send(await startBulkTranslation(request.body, request.adminUser!.id, accessFor(request)));
}

export async function getBulkTranslateRun(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await readBulkTranslationRun(request.params.id, accessFor(request)));
}
