import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import {
  extendHold,
  listHoldsForAdmin,
  releaseHold,
  type HoldListQuery,
  type HoldScope,
} from "../../services/cart/reservation-admin.service.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import { convertHoldToDraft } from "../../services/order/order-desk.service.js";
import { toOrderDTO } from "../../models/order/order.mappers.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * The acting organisation, and the reach this operator's grants give (#704).
 *
 * `Reservation` is scoped through a parent, so it carries no organisation column
 * and there is nothing on the row for a generic rule to catch — every handler
 * here has to say which organisation it is working in.
 *
 * The permission is the one the ROUTE is gated on: `order_desk.list` for the
 * queue, `order_desk.edit` for the three actions. Both are granted by
 * `order_desk:manage`, which seeded roles hold — which is why this one was
 * reachable and #692 was not.
 */
function actor(request: FastifyRequest, permission: string): HoldScope {
  const admin = request.adminUser!;
  return {
    organizationId: admin.organization?.id ?? ROOT_ORGANIZATION_ID,
    orgScope: orgScopeFor(admin.grants, permission),
  };
}

export async function getAdminHolds(
  request: FastifyRequest<{ Querystring: HoldListQuery & PageRequest }>,
  reply: FastifyReply,
) {
  const result = await listHoldsForAdmin(request.query, actor(request, "order_desk.list"));
  return reply.code(200).send(result);
}

/* --- extend, release, convert (M39 T39.4b, T39.4c) ------------------------ */

export async function postAdminExtendHold(
  request: FastifyRequest<{ Params: { id: string }; Body: { hours: number; reason: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const result = await extendHold(request.params.id, request.body, {
    adminUserId: admin.id,
    capabilities: admin.capabilities,
    ...actor(request, "order_desk.edit"),
  });
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.HoldExtended,
      targetType: AuditTargetType.Order,
      targetId: request.params.id,
      metadata: {
        hours: request.body.hours,
        until: result.expiresAt.toISOString(),
        reason: request.body.reason,
        // Recorded separately, so "what did we wave through" is a query rather
        // than a reading of every hold.
        overrode: result.overridden,
      },
    },
    request.log,
  );
  return reply
    .code(200)
    .send({ ok: true, expiresAt: result.expiresAt.toISOString(), overridden: result.overridden });
}

export async function postAdminReleaseHold(
  request: FastifyRequest<{ Params: { id: string }; Body: { reason: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const result = await releaseHold(
    request.params.id,
    request.body.reason,
    actor(request, "order_desk.edit"),
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.HoldReleased,
      targetType: AuditTargetType.Order,
      targetId: request.params.id,
      metadata: { productEntryId: result.productEntryId, reason: request.body.reason },
    },
    request.log,
  );
  return reply.code(200).send({ ok: true, expiresAt: null, overridden: false });
}

export async function postAdminConvertHold(
  request: FastifyRequest<{ Params: { id: string }; Body: { orderId: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const raw = request.headers["if-match"];
  const value = Array.isArray(raw) ? (raw as unknown[])[0] : (raw as unknown);
  const expected =
    typeof value === "string" ? Number.parseInt(value.replace(/"/g, "").trim(), 10) : Number.NaN;
  const order = await convertHoldToDraft(
    request.params.id,
    request.body.orderId,
    actor(request, "order_desk.edit"),
    adminAccess(request.adminUser!, "order_desk.edit"),
    Number.isInteger(expected) ? expected : undefined,
    {
      mayAddUnpublished: permissionGranted(
        request.adminUser!.grants,
        "order_desk.unpublished.create",
      ),
    },
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.HoldConverted,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: { holdId: request.params.id },
    },
    request.log,
  );
  return reply.code(200).send({ order: toOrderDTO(order) });
}
