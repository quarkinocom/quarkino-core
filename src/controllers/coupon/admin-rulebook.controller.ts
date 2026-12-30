import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createRulebookForAdmin,
  getRulebookForAdmin,
  listRulebooksForAdmin,
  previewRulebookForAdmin,
  publishRulebookForAdmin,
  mintCodesForRulebook,
  updateRulebookDraftForAdmin,
  type CreateRulebookBody,
  type MintCodesBody,
  type PreviewRulebookBody,
  type UpdateRulebookBody,
} from "../../services/coupon/rulebook-admin.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

export async function getRulebooks(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await listRulebooksForAdmin(request.query, request.adminUser!.organization.id));
}

export async function getRulebookById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    rulebook: await getRulebookForAdmin(request.params.id, request.adminUser!.organization.id),
  });
}

export async function postRulebook(
  request: FastifyRequest<{ Body: CreateRulebookBody }>,
  reply: FastifyReply,
) {
  const rulebook = await createRulebookForAdmin(request.body, request.adminUser!.organization.id);
  return reply.code(201).send({ rulebook });
}

export async function patchRulebook(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateRulebookBody }>,
  reply: FastifyReply,
) {
  const rulebook = await updateRulebookDraftForAdmin(
    request.params.id,
    request.body,
    request.adminUser!.organization.id,
    request.user.userId,
  );
  return reply.code(200).send({ rulebook });
}

/**
 * Publish, and record it (AC10).
 *
 * The version row already says WHO published it. It does not say that the
 * pointer moved, and that is the act: swapping it changed what every code
 * backed by this rulebook is worth, at once, including codes already out. The
 * audit entry carries the version number so "who decided this, and when" is
 * answerable without joining anything.
 */
export async function postRulebookPublish(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const result = await publishRulebookForAdmin(
    request.params.id,
    request.adminUser!.organization.id,
    request.user.userId,
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.CouponRulebookPublish,
      targetType: AuditTargetType.CouponRulebook,
      targetId: request.params.id,
      metadata: { version: result.version.version, versionId: result.version.id },
      organizationId: request.adminUser!.organization.id,
    },
    request.log,
  );
  return reply.code(201).send(result);
}

/**
 * Mint codes behind this rulebook (AC3).
 *
 * Audited as a coupon CREATE, once per code: the audit log answers "who made
 * this code" and a batch entry would answer it for fifty codes at once, which
 * is the same as not answering it.
 */
export async function postRulebookCodes(
  request: FastifyRequest<{ Params: { id: string }; Body: MintCodesBody }>,
  reply: FastifyReply,
) {
  const coupons = await mintCodesForRulebook(
    request.params.id,
    request.body,
    request.adminUser!.organization.id,
  );
  for (const coupon of coupons) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.CouponCreate,
        targetType: AuditTargetType.Coupon,
        targetId: coupon.id,
        metadata: { rulebookId: request.params.id },
        organizationId: request.adminUser!.organization.id,
      },
      request.log,
    );
  }
  return reply.code(201).send({ coupons });
}

/**
 * Preview. Not audited, and not a mistake: it reads a draft the same caller may
 * already read through `GET /:id`, and it writes nothing — an audit entry per
 * keystroke in a rule editor would bury the publishes that matter.
 */
export async function postRulebookPreview(
  request: FastifyRequest<{ Params: { id: string }; Body: PreviewRulebookBody }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    preview: await previewRulebookForAdmin(
      request.params.id,
      request.body,
      request.adminUser!.organization.id,
      await resolveRequestLocale(request),
    ),
  });
}
