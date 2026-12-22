import type { FastifyReply, FastifyRequest } from "fastify";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import {
  createCouponForAdmin,
  deleteCouponForAdmin,
  getCouponForAdmin,
  listCouponsForAdmin,
  updateCouponForAdmin,
  type CreateCouponBody,
  type UpdateCouponBody,
} from "../../services/coupon/coupon-admin.service.js";
import { describeCouponRuleTypes } from "../../services/coupon/rule-descriptors.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

function auditCoupon(request: FastifyRequest, action: AuditActionValue, couponId: string) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.Coupon,
      targetId: couponId,
    },
    request.log,
  );
}

/** The rule types and the typed settings each takes (#144). Read from the registry the write is checked against. */
export function getCouponRuleTypes(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send({ items: describeCouponRuleTypes() });
}

export async function getCoupons(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  const query = await withLabelFilter(request.query, "coupons", request.adminUser!.id);
  return reply.code(200).send(await listCouponsForAdmin(query, request.adminUser!.organization.id));
}

export async function getCouponById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const coupon = await getCouponForAdmin(request.params.id, request.adminUser!.organization.id);
  const labels = await labelsVisibleOn(request.adminUser!.id, "coupons", request.params.id);
  return reply.code(200).send({ coupon, labels });
}

export async function postCoupon(
  request: FastifyRequest<{ Body: CreateCouponBody }>,
  reply: FastifyReply,
) {
  const coupon = await createCouponForAdmin(request.body, request.adminUser!.organization.id);
  await auditCoupon(request, AuditAction.CouponCreate, coupon.id);
  return reply.code(201).send({ coupon });
}

export async function patchCoupon(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateCouponBody }>,
  reply: FastifyReply,
) {
  const coupon = await updateCouponForAdmin(
    request.params.id,
    request.body,
    request.adminUser!.organization.id,
  );
  await auditCoupon(request, AuditAction.CouponUpdate, coupon.id);
  return reply.code(200).send({ coupon });
}

export async function deleteCouponHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteCouponForAdmin(request.params.id, request.adminUser!.organization.id);
  await auditCoupon(request, AuditAction.CouponDelete, request.params.id);
  return reply.code(204).send();
}
