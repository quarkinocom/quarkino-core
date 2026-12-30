import type { FastifyReply, FastifyRequest } from "fastify";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { speaksForTheInstance } from "../../services/authz/org-reach.js";
import { ConflictError } from "../../utils/app-error.js";
import { resolveAdminActors } from "../../services/actor/actor.js";
import { releaseOrderCoupon } from "../../services/coupon/coupon-release.service.js";
import {
  closeOrder,
  listOrderReopens,
  reopenOrder,
} from "../../services/order/order-close.service.js";
import {
  advanceOrderStatus,
  describeOrderForAdmin,
  getOrderForAdmin,
  getOrderPageForAdmin,
  listOrdersForAdmin,
  refundOrder,
} from "../../services/order/order-admin.service.js";
import {
  abandonDraftOrder,
  addDraftLine,
  addFreeLine,
  clearOrderAdjustment,
  createDeskCustomer,
  createDraftOrder,
  recomputeDraft,
  applyDraftCoupon,
  finaliseDraftOrder,
  listDraftShippingOptions,
  removeDraftCoupon,
  removeDraftLine,
  setDraftAddress,
  setDraftNotificationSuppression,
  setDraftPriceLock,
  setDraftProvenance,
  setDraftShipping,
  setLineOverride,
  setOrderAdjustment,
  recordOrderHandover,
  type DeskSeller,
  type DraftLineInput,
  type DraftShippingInput,
  type FinaliseDraftInput,
  type FreeLineInput,
  type DeskCustomerInput,
  type DraftProvenanceInput,
  type OrderAdjustmentInput,
  type RecordHandoverInput,
} from "../../services/order/order-desk.service.js";
import { operatorRefundsOf } from "../../services/order/order-refunds.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { refundOrderExcess } from "../../services/order/order-excess-refund.service.js";
import { settlementOfOrder } from "../../services/order/order-settlement.js";
import { sendDraft } from "./draft-answer.js";
import {
  recordPaymentReturned,
  type ReturnPaymentInput,
} from "../../services/order/order-payment-return.service.js";
import { notifyDiscretionaryDiscount } from "../../services/order/order-pricing-notify.js";
import { listDeliveries } from "../../services/order/admin-order-view.js";
import {
  addLineToOrder,
  loadEditableOrder,
  removeLineFromOrder,
  setOrderAddress,
  type EditOrderLineInput,
} from "../../services/order/order-edit.service.js";
import {
  listPaymentLinks,
  mintPaymentLink,
  revokePaymentLink,
} from "../../services/checkout/payment-link.service.js";
import {
  recordOrderPayment,
  type RecordPaymentInput,
} from "../../services/order/order-payment-record.service.js";
import type { AddressSnapshot } from "../../services/order/order-composition.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import {
  listCustomerAddresses,
  lookupCustomers,
  lookupPieces,
} from "../../services/order/order-desk-lookup.service.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import { toAdminOrderDTO, toOrderDTO } from "../../models/order/order.mappers.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";

export async function getAdminOrders(
  request: FastifyRequest<{
    Querystring: { status?: string; page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  const query = await withLabelFilter(request.query, "orders", request.adminUser!.id);
  const result = await listOrdersForAdmin(query, request.adminUser!.organization.id);
  return reply.code(200).send(result);
}

/** GET /admin/orders/deliveries — the seats booked in a range of days (#348). */
export async function getAdminDeliveries(
  request: FastifyRequest<{
    Querystring: { from: string; to: string; methodId?: string; page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listDeliveries(request.query, reach(request, "orders.list")));
}

export async function getAdminOrderById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const order = await getOrderPageForAdmin(request.params.id, reach(request, "orders.view"));
  const labels = await labelsVisibleOn(request.adminUser!.id, "orders", request.params.id);
  const refunds = await operatorRefundsOf(order.id);
  // The moves this operator may make now and the customer's payment, so the
  // page does not join the workflow and the capabilities itself (F-516).
  const { availableMoves, payment } = await describeOrderForAdmin(order, {
    adminUserId: request.adminUser!.id,
    capabilities: request.adminUser!.capabilities,
  });
  return reply.code(200).send({ order: { ...order, refunds }, labels, availableMoves, payment });
}

export async function patchAdminOrderStatus(
  request: FastifyRequest<{
    Params: { id: string };
    Body: {
      status: string;
      trackingCode?: string | null;
      estimatedDeliveryAt?: string | null;
      note?: string | null;
      reason?: string | null;
      cancellationReasonKey?: string;
      expectedState?: string;
    };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const order = await advanceOrderStatus(
    request.params.id,
    // One order, named in the address, moved by a person: that is the
    // confirmation a cancel asks for (F-199). The reason comes with it.
    { ...request.body, confirm: true },
    reach(request, "orders.edit"),
    // The NAMED actor (#930). Without one the service defaults to
    // `{ kind: "system" }`, and `permitted()` returns null on that branch
    // before it ever reads the transition's `requiredCapability` — so the
    // workflow's own gate, the whole reason those rows exist, was never
    // consulted from this route. The desk handlers below have always passed it.
    { actor: { kind: "admin", adminUserId: admin.id, capabilities: admin.capabilities } },
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.OrderStatusChange,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: {
        status: request.body.status,
        ...(request.body.reason ? { reason: request.body.reason } : {}),
      },
    },
    request.log,
  );
  return reply.code(200).send({ order });
}

export async function postAdminOrderRefund(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  // 🔴 Two things this handler did not do, and it moves money.
  //
  // It passed no reach, so the order was resolved by id alone — an operator
  // holding `orders.process` in one organisation could refund another's order.
  // Wave 1's exemption for `transitionOrder` says what authorises is "the admin
  // HANDLER, which resolves through `findOrderInOrganization`"; that is true of
  // the status handler above and was never true of this one.
  //
  // And it passed no actor, so the transition ran as the system and the
  // `refund` row's own `requiredCapability` was never consulted (#930).
  const order = await refundOrder(request.params.id, reach(request, "orders.process"), {
    kind: "admin",
    adminUserId: admin.id,
    capabilities: admin.capabilities,
  });
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.OrderRefund,
      targetType: AuditTargetType.Order,
      targetId: order.id,
    },
    request.log,
  );
  return reply.code(200).send({ order });
}

/**
 * Closing an order and reopening one (M50 T50.5a, #278).
 *
 * Both audited. "Who closed this period" is a question asked months later, and
 * the order's own columns cannot answer it once the order has been reopened —
 * `closedByAdminId` is nulled by the reopen, deliberately, because a closure
 * that has been reversed is not a closure. The audit log and the reopen history
 * are what remain, and between them they carry the whole sequence.
 */
export async function postAdminOrderClose(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const closed = await closeOrder(
    request.params.id,
    request.user.userId,
    reach(request, "orders.process"),
  );
  const order = toOrderDTO(closed);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.OrderClose,
      targetType: AuditTargetType.Order,
      targetId: order.id,
    },
    request.log,
  );
  return reply.code(200).send({ order });
}

export async function postAdminOrderReopen(
  request: FastifyRequest<{ Params: { id: string }; Body: { reason: string } }>,
  reply: FastifyReply,
) {
  const reopened = await reopenOrder(
    request.params.id,
    request.user.userId,
    request.body.reason,
    reach(request, "orders.reopen.create"),
  );
  const order = toOrderDTO(reopened);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.OrderReopen,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      // The reason is the point of the record, so it is in the audit entry too
      // rather than only in the history table — an investigator reading the log
      // should not have to join to find out why.
      metadata: { reason: request.body.reason.trim() },
    },
    request.log,
  );
  return reply.code(200).send({ order });
}

/**
 * Recording who physically received the goods (M50 T50.7, #280).
 *
 * The response is the ADMIN shape, because an operator who has just recorded a
 * recipient must be able to read the recipient back — and it is the only order
 * write that returns it. The customer's own read of the same order does not
 * carry the field at all (D50.7).
 */
export async function postAdminOrderHandover(
  request: FastifyRequest<{ Params: { id: string }; Body: RecordHandoverInput }>,
  reply: FastifyReply,
) {
  const updated = await recordOrderHandover(
    request.params.id,
    request.body,
    request.user.userId,
    reach(request, "orders.process"),
  );
  const order = {
    ...toAdminOrderDTO(updated),
    refunds: await operatorRefundsOf(updated.id),
  };
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.OrderHandover,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      // Not the recipient's name. The audit log is read by more people than
      // hold the order's personal-data capability, and a name copied into it
      // would be a second, unclassified home for the same personal datum.
      metadata: { handedOverAt: order.handedOverAt },
    },
    request.log,
  );
  return reply.code(200).send({ order });
}

export async function getAdminOrderReopens(
  request: FastifyRequest<{ Params: { id: string }; Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  const { reopens, total, page, pageSize } = await listOrderReopens(
    request.params.id,
    reach(request, "orders.view"),
    request.query,
  );
  // One query for the page, not one per row. An operator who has since been
  // deleted resolves to a tombstone rather than disappearing — the record that
  // a settled period was reopened must not thin out when somebody leaves.
  const actors = await resolveAdminActors(reopens.map((row) => row.actorId));
  return reply.code(200).send({
    reopens: reopens.map((row) => ({ ...row, actor: actors.get(row.actorId) ?? null })),
    total,
    page,
    pageSize,
  });
}

/**
 * Handing a coupon redemption back (M50 T50.6, #284).
 *
 * Audited with the reason, which is AC 7 and is the point of the record: the
 * question asked later is "why does this campaign show one fewer use than
 * orders sold", and knowing who was permitted to do it is not knowing why.
 */
export async function postAdminOrderCouponRelease(
  request: FastifyRequest<{ Params: { id: string; code: string }; Body: { reason: string } }>,
  reply: FastifyReply,
) {
  const { order, restoredCents } = await releaseOrderCoupon(
    request.params.id,
    request.params.code,
    request.user.userId,
    reach(request, "coupons.release.create"),
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.CouponReleased,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: {
        code: request.params.code.trim().toUpperCase(),
        reason: request.body.reason.trim(),
        restoredCents,
      },
    },
    request.log,
  );
  return reply.code(200).send({ order: toOrderDTO(order), restoredCents });
}

/**
 * The order desk (M39 T39.1b). Opening a draft and giving up on one are both
 * audited: the desk composes orders at negotiated prices for people who are not
 * in the room, and "who built this" is part of the record, not metadata.
 */
export async function postAdminDraftOrder(
  request: FastifyRequest<{
    Body: {
      userId?: string | null;
      email?: string | null;
      phone?: string | null;
      locale?: string | null;
      lines: DraftLineInput[];
    };
  }>,
  reply: FastifyReply,
) {
  const order = await createDraftOrder({
    organizationId: request.adminUser!.organization.id,
    reach: reach(request, "order_desk.create"),
    userId: request.body.userId ?? null,
    email: request.body.email ?? null,
    phone: request.body.phone ?? null,
    locale: request.body.locale ?? null,
    lines: request.body.lines,
    seller: deskSeller(request),
    createdByAdminId: request.adminUser!.id,
  });
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.OrderDraftCreate,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: { lines: order.lines.length, totalCents: order.totalCents },
    },
    request.log,
  );
  return reply.code(201).send({ order });
}

export async function postAdminAbandonDraftOrder(
  request: FastifyRequest<{ Params: { id: string }; Body: { reason?: string | null } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const order = await abandonDraftOrder(
    request.params.id,
    { kind: "admin", adminUserId: admin.id, capabilities: admin.capabilities },
    reach(request, "order_desk.edit"),
    request.body?.reason ?? null,
    expectedVersionOf(request),
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderDraftAbandon,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      ...(request.body?.reason ? { metadata: { reason: request.body.reason } } : {}),
    },
    request.log,
  );
  return reply.code(200).send({ order });
}

/**
 * The version the caller read, from `If-Match` (M39 T39.1i).
 *
 * Undefined when the header is absent or unparseable, and the service refuses
 * that rather than defaulting it — the whole point is that a client which
 * forgot to send one has a broken concurrency check, not a fresh read.
 */
/**
 * The caller's organisation reach for one permission (#850, #1052).
 *
 * `GET /admin/orders/` narrowed and every by-id handler beside it did not, so
 * an operator could read, CLOSE and REOPEN another organisation's orders by
 * naming one. Each handler asks with the permission its OWN route declares:
 * `orders.view` and `order_desk.edit` can be granted with different
 * organisation reach, and one shared constant here would be the quiet widening
 * this repair exists to remove.
 */
function reach(request: FastifyRequest, permission: string) {
  return adminAccess(request.adminUser!, permission);
}

function expectedVersionOf(request: FastifyRequest): number | undefined {
  // `IncomingHttpHeaders` types an arbitrary header as `any`, so it is narrowed
  // here rather than trusted — the value decides whether a money mutation runs.
  const raw: unknown = request.headers["if-match"];
  const value = Array.isArray(raw) ? (raw as unknown[])[0] : raw;
  if (typeof value !== "string") return undefined;
  const parsed = Number.parseInt(value.replace(/"/g, "").trim(), 10);
  return Number.isInteger(parsed) ? parsed : undefined;
}

export async function putAdminDraftOrderPriceLock(
  request: FastifyRequest<{ Params: { id: string }; Body: { priceLocked: boolean } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const order = await setDraftPriceLock(
    request.params.id,
    request.body.priceLocked,
    { adminUserId: admin.id },
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  return sendDraft(request, reply, order);
}

/** The draft an operator is building, re-priced on every read (M39 T39.1c). */
export async function getAdminDraftOrder(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const order = await recomputeDraft(request.params.id, reach(request, "order_desk.view"));
  return sendDraft(request, reply, order);
}

export async function postAdminDraftOrderLine(
  request: FastifyRequest<{ Params: { id: string }; Body: DraftLineInput }>,
  reply: FastifyReply,
) {
  const order = await addDraftLine(
    request.params.id,
    request.body,
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
    deskSeller(request),
  );
  return sendDraft(request, reply, order, 201);
}

export async function deleteAdminDraftOrderLine(
  request: FastifyRequest<{ Params: { id: string; lineId: string } }>,
  reply: FastifyReply,
) {
  const order = await removeDraftLine(
    request.params.id,
    request.params.lineId,
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  return sendDraft(request, reply, order);
}

/* --- the operator's lookup surface (M39 T39.1d) --------------------------- */

/** What this operator may sell from the desk beyond the published catalogue (D39.3, F-084). */
function deskSeller(request: FastifyRequest): DeskSeller {
  return {
    mayAddUnpublished: permissionGranted(
      request.adminUser!.grants,
      "order_desk.unpublished.create",
    ),
  };
}

export async function getAdminDeskPieces(
  request: FastifyRequest<{ Querystring: { q: string } }>,
  reply: FastifyReply,
) {
  // D39.3 — an unpublished piece is returned ONLY to an operator who may sell
  // one. Without the capability it is not refused, it is absent: an operator
  // who cannot sell it has no business knowing it exists.
  const includeUnpublished = permissionGranted(
    request.adminUser!.grants,
    "order_desk.unpublished.create",
  );
  const pieces = await lookupPieces(request.query.q, {
    includeUnpublished,
    organizationId: request.adminUser!.organization.id,
  });
  return reply.header("cache-control", "private, no-store").code(200).send({ pieces });
}

export async function getAdminDeskCustomers(
  request: FastifyRequest<{ Querystring: { q: string } }>,
  reply: FastifyReply,
) {
  const customers = await lookupCustomers(request.query.q, reach(request, "order_desk.view"));
  // Audited BEFORE the reply, and unconditionally: a search that returned
  // nothing is still a search of the customer database.
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.OrderDeskCustomerSearch,
      targetType: AuditTargetType.User,
      targetId: null,
      metadata: { query: request.query.q, hits: customers.length },
    },
    request.log,
  );
  return reply.header("cache-control", "private, no-store").code(200).send({ customers });
}

export async function getAdminDeskCustomerAddresses(
  request: FastifyRequest<{ Params: { userId: string } }>,
  reply: FastifyReply,
) {
  const addresses = await listCustomerAddresses(
    request.params.userId,
    reach(request, "order_desk.view"),
  );
  return reply.header("cache-control", "private, no-store").code(200).send({ addresses });
}

/* --- the rest of a draft (M39 T39.1f) ------------------------------------- */

export async function putAdminDraftOrderAddress(
  request: FastifyRequest<{ Params: { id: string }; Body: { address: AddressSnapshot | null } }>,
  reply: FastifyReply,
) {
  const order = await setDraftAddress(
    request.params.id,
    request.body.address,
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  return sendDraft(request, reply, order);
}

export async function putAdminDraftOrderShipping(
  request: FastifyRequest<{ Params: { id: string }; Body: DraftShippingInput }>,
  reply: FastifyReply,
) {
  const order = await setDraftShipping(
    request.params.id,
    request.body,
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  return sendDraft(request, reply, order);
}

/** The methods the draft may be sent by, at the fee each would charge (#222). */
export async function getAdminDraftOrderShippingOptions(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listDraftShippingOptions(
        request.params.id,
        reach(request, "order_desk.view"),
        await resolveRequestLocale(request),
      ),
    );
}

export async function postAdminDraftOrderCoupon(
  request: FastifyRequest<{ Params: { id: string }; Body: { code: string } }>,
  reply: FastifyReply,
) {
  const order = await applyDraftCoupon(
    request.params.id,
    request.body.code,
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  return sendDraft(request, reply, order);
}

export async function deleteAdminDraftOrderCoupon(
  request: FastifyRequest<{ Params: { id: string; code: string } }>,
  reply: FastifyReply,
) {
  const order = await removeDraftCoupon(
    request.params.id,
    request.params.code,
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  return sendDraft(request, reply, order);
}

export async function postAdminFinaliseDraftOrder(
  request: FastifyRequest<{ Params: { id: string }; Body: FinaliseDraftInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const order = await finaliseDraftOrder(
    request.params.id,
    { kind: "admin", adminUserId: admin.id, capabilities: admin.capabilities },
    request.body,
    reach(request, "order_desk.process"),
    expectedVersionOf(request),
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderDraftFinalise,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: {
        orderNumber: order.orderNumber,
        totalCents: order.totalCents,
        consentChannel: request.body.consent.channel,
      },
    },
    request.log,
  );
  return reply.code(200).send({ order: toOrderDTO(order) });
}

export async function postAdminDraftOrderFreeLine(
  request: FastifyRequest<{ Params: { id: string }; Body: FreeLineInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const order = await addFreeLine(
    request.params.id,
    request.body,
    { adminUserId: admin.id, capabilities: admin.capabilities },
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderFreeLineAdd,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: {
        title: request.body.title,
        unitPriceCents: request.body.unitPriceCents,
        quantity: request.body.quantity ?? 1,
        taxClassKey: request.body.taxClassKey,
        reason: request.body.reason,
      },
    },
    request.log,
  );
  return sendDraft(request, reply, order, 201);
}

/* --- discretionary pricing (M39 T39.3) ------------------------------------ */

export async function putAdminDraftOrderAdjustment(
  request: FastifyRequest<{ Params: { id: string }; Body: OrderAdjustmentInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const before = await getOrderForAdmin(request.params.id, reach(request, "orders.view"));
  const order = await setOrderAdjustment(
    request.params.id,
    request.body,
    { adminUserId: admin.id, capabilities: admin.capabilities },
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  // The amount BEFORE and AFTER, on every use (D39.1). Unbounded pricing makes
  // the record the control; a row saying only "a discount happened" would not be.
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderAdjustment,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: {
        fromCents: before.manualDiscountCents,
        toCents: order.manualDiscountCents,
        totalBeforeCents: before.totalCents,
        totalAfterCents: order.totalCents,
        reason: request.body.reason,
      },
    },
    request.log,
  );
  await notifyDiscretionaryDiscount({
    orderNumber: order.orderNumber,
    instrument: "discount",
    amountCents: order.manualDiscountCents,
    currency: order.currency,
    reason: request.body.reason,
    actor: admin.email ?? admin.id,
  });
  return sendDraft(request, reply, order);
}

export async function deleteAdminDraftOrderAdjustment(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const before = await getOrderForAdmin(request.params.id, reach(request, "orders.view"));
  const order = await clearOrderAdjustment(
    request.params.id,
    { capabilities: admin.capabilities },
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderAdjustment,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: {
        fromCents: before.manualDiscountCents,
        toCents: 0,
        totalBeforeCents: before.totalCents,
        totalAfterCents: order.totalCents,
      },
    },
    request.log,
  );
  return sendDraft(request, reply, order);
}

export async function putAdminDraftOrderLineOverride(
  request: FastifyRequest<{
    Params: { id: string; lineId: string };
    Body: { unitPriceCents: number | null; reason?: string };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const before = await getOrderForAdmin(request.params.id, reach(request, "orders.view"));
  const beforeLine = before.lines.find((line) => line.id === request.params.lineId);
  const order = await setLineOverride(
    request.params.id,
    request.params.lineId,
    { unitPriceCents: request.body.unitPriceCents, reason: request.body.reason ?? "" },
    { adminUserId: admin.id, capabilities: admin.capabilities },
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderLineOverride,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: {
        lineId: request.params.lineId,
        fromCents: beforeLine?.overriddenUnitPriceCents ?? beforeLine?.unitPriceCents ?? 0,
        toCents: request.body.unitPriceCents,
        totalBeforeCents: before.totalCents,
        totalAfterCents: order.totalCents,
        ...(request.body.reason ? { reason: request.body.reason } : {}),
      },
    },
    request.log,
  );
  if (request.body.unitPriceCents !== null) {
    const catalogue = beforeLine?.unitPriceCents ?? 0;
    await notifyDiscretionaryDiscount({
      orderNumber: order.orderNumber,
      instrument: "price override",
      amountCents: Math.max(0, catalogue - request.body.unitPriceCents),
      currency: order.currency,
      reason: request.body.reason ?? "",
      actor: admin.email ?? admin.id,
    });
  }
  return sendDraft(request, reply, order);
}

/**
 * Creates a customer from the desk (M39 T39.1e).
 *
 * Audited as a user creation, because that is what it is: an account now exists
 * that its owner did not ask for, and "who made this" is the first question
 * anybody asks about it.
 */
export async function postAdminDeskCustomer(
  request: FastifyRequest<{ Body: DeskCustomerInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const operator = { id: admin.id, reach: reach(request, "order_desk.create") };
  const customer = await createDeskCustomer(
    request.body,
    request.server.config.PUBLIC_APP_URL,
    operator,
  ).catch(async (error: unknown) => {
    // Asking whether an address is taken is a question about a person, answered.
    if (error instanceof ConflictError && !speaksForTheInstance(operator.reach)) {
      await recordAudit(
        {
          actorId: admin.id,
          action: AuditAction.OrderDeskCustomerSearch,
          targetType: AuditTargetType.User,
          targetId: null,
          metadata: {
            query: request.body.email || request.body.phone || null,
            hits: 1,
            via: "create",
          },
        },
        request.log,
      );
    }
    throw error;
  });
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.UserCreate,
      targetType: AuditTargetType.User,
      targetId: customer.userId,
      metadata: { source: "order_desk" },
    },
    request.log,
  );
  return reply.code(201).send({ customer });
}

/* --- provenance (M39 T39.1h) ---------------------------------------------- */

export async function putAdminDraftOrderProvenance(
  request: FastifyRequest<{ Params: { id: string }; Body: DraftProvenanceInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const before = await getOrderForAdmin(request.params.id, reach(request, "orders.view"));
  const order = await setDraftProvenance(
    request.params.id,
    request.body,
    { adminUserId: admin.id },
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  // Backdating moves revenue between periods. The audit row carries the FROM
  // and the TO, because "an operator changed the date" without both is not an
  // answer to the question an accountant will ask.
  if (request.body.effectiveAt !== undefined) {
    await recordAudit(
      {
        actorId: admin.id,
        action: AuditAction.OrderBackdated,
        targetType: AuditTargetType.Order,
        targetId: order.id,
        metadata: {
          from: before.effectiveAt,
          to: order.effectiveAt,
          createdAt: order.createdAt,
        },
      },
      request.log,
    );
  }
  return sendDraft(request, reply, order);
}

export async function putAdminDraftOrderSuppression(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { suppressed: boolean; reason?: string };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const order = await setDraftNotificationSuppression(
    request.params.id,
    request.body.suppressed,
    request.body.reason ?? "",
    { adminUserId: admin.id, capabilities: admin.capabilities },
    reach(request, "order_desk.edit"),
    expectedVersionOf(request),
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderNotificationsSuppressed,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: {
        suppressed: request.body.suppressed,
        ...(request.body.reason ? { reason: request.body.reason } : {}),
      },
    },
    request.log,
  );
  return sendDraft(request, reply, order);
}

/* --- paying an order somebody else built (M39 T39.5) ---------------------- */

export async function postAdminPaymentLink(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { ttlHours?: number; replaceExisting?: boolean };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  // `replaceExisting` travels INTO the mint, which revokes after resolving the
  // order in reach — revoked here first, another organisation's links were
  // gone before anything had asked whose order it was (#1110).
  const link = await mintPaymentLink(
    request.params.id,
    reach(request, "order_desk.process"),
    { adminUserId: admin.id },
    {
      ...(request.body?.ttlHours === undefined ? {} : { ttlHours: request.body.ttlHours }),
      ...(request.body?.replaceExisting ? { replaceExisting: true } : {}),
    },
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.PaymentLinkMinted,
      targetType: AuditTargetType.Order,
      targetId: request.params.id,
      // The TOKEN is never in the audit row. The audit log has a wider
      // readership than the people who may mint one.
      metadata: { linkId: link.id, amountCents: link.amountCents },
    },
    request.log,
  );
  return reply
    .header("cache-control", "private, no-store")
    .code(201)
    .send({
      link: {
        id: link.id,
        token: link.token,
        url: link.url,
        expiresAt: link.expiresAt.toISOString(),
        amountCents: link.amountCents,
      },
    });
}

export async function getAdminPaymentLinks(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send({ links: await listPaymentLinks(request.params.id, reach(request, "orders.view")) });
}

export async function deleteAdminPaymentLink(
  request: FastifyRequest<{ Params: { id: string; linkId: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const access = reach(request, "order_desk.process");
  await revokePaymentLink(request.params.linkId, request.params.id, access);
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.PaymentLinkRevoked,
      targetType: AuditTargetType.Order,
      targetId: request.params.id,
      metadata: { linkId: request.params.linkId },
    },
    request.log,
  );
  return reply.code(200).send({ links: await listPaymentLinks(request.params.id, access) });
}

export async function postAdminRecordPayment(
  request: FastifyRequest<{ Params: { id: string }; Body: RecordPaymentInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const result = await recordOrderPayment(
    request.params.id,
    reach(request, "order_desk.payments.create"),
    request.body,
    { adminUserId: admin.id, capabilities: admin.capabilities },
  );
  // As sensitive as a refund, and audited the same way: who, how much, by what
  // means, and dated when the money actually arrived.
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderPaymentRecorded,
      targetType: AuditTargetType.Order,
      targetId: request.params.id,
      metadata: {
        amountCents: request.body.amountCents,
        method: request.body.method,
        effectiveAt: request.body.effectiveAt ?? null,
        bankRef: request.body.bankRef ?? null,
        paidCents: result.paidCents,
        status: result.status,
      },
    },
    request.log,
  );
  return reply.code(201).send(result);
}

/** Money given back by hand (#9: F-101), audited as closely as money received. */
export async function postAdminReturnPayment(
  request: FastifyRequest<{ Params: { id: string }; Body: ReturnPaymentInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const result = await recordPaymentReturned(
    request.params.id,
    reach(request, "order_desk.payments.create"),
    request.body,
    { adminUserId: admin.id, capabilities: admin.capabilities },
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderPaymentReturned,
      targetType: AuditTargetType.Order,
      targetId: request.params.id,
      metadata: {
        amountCents: request.body.amountCents,
        method: request.body.method,
        reason: request.body.reason,
        effectiveAt: request.body.effectiveAt ?? null,
        bankRef: request.body.bankRef ?? null,
        paidCents: result.paidCents,
        status: result.status,
      },
    },
    request.log,
  );
  return reply.code(201).send(result);
}

/** What is held past the total goes back through the gateway (#79); audited as a refund is. */
export async function postAdminExcessRefund(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const result = await refundOrderExcess(request.params.id, reach(request, "orders.process"), {
    kind: "admin",
    adminUserId: admin.id,
    capabilities: admin.capabilities,
  });
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderExcessRefunded,
      targetType: AuditTargetType.Order,
      targetId: request.params.id,
      metadata: { amountCents: result.amountCents },
    },
    request.log,
  );
  return reply.code(201).send(result);
}

/* --- editing an order that already exists (M39 T39.1j) -------------------- */

export async function getAdminOrderEditPolicy(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const { order, policy } = await loadEditableOrder(
    request.params.id,
    reach(request, "orders.view"),
  );
  return reply.code(200).send({ policy, settlement: await settlementOfOrder(order) });
}

export async function postAdminOrderLine(
  request: FastifyRequest<{ Params: { id: string }; Body: EditOrderLineInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const before = await getOrderForAdmin(request.params.id, reach(request, "orders.view"));
  const { order, settlement, cataloguePriceCents } = await addLineToOrder(
    request.params.id,
    request.body,
    reach(request, "orders.edit"),
    { capabilities: admin.capabilities },
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderEdited,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      // The field-level diff an edit to a SETTLED financial record has to leave
      // behind: what changed, from what, to what, and what it now leaves owing.
      metadata: {
        change: "line_added",
        title: request.body.title,
        // What was asked for the piece and what it was put on for (#348).
        unitPriceCents: request.body.unitPriceCents,
        cataloguePriceCents,
        totalBeforeCents: before.totalCents,
        totalAfterCents: order.totalCents,
        owedCents: settlement.owedCents,
        refundableCents: settlement.refundableCents,
      },
    },
    request.log,
  );
  return reply.code(201).send({ order: toOrderDTO(order), settlement });
}

export async function deleteAdminOrderLine(
  request: FastifyRequest<{ Params: { id: string; lineId: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const before = await getOrderForAdmin(request.params.id, reach(request, "orders.view"));
  const { order, settlement } = await removeLineFromOrder(
    request.params.id,
    request.params.lineId,
    reach(request, "orders.edit"),
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderEdited,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: {
        change: "line_removed",
        lineId: request.params.lineId,
        totalBeforeCents: before.totalCents,
        totalAfterCents: order.totalCents,
        owedCents: settlement.owedCents,
        refundableCents: settlement.refundableCents,
      },
    },
    request.log,
  );
  return reply.code(200).send({ order: toOrderDTO(order), settlement });
}

export async function putAdminOrderAddress(
  request: FastifyRequest<{ Params: { id: string }; Body: { address: AddressSnapshot } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const order = await setOrderAddress(
    request.params.id,
    request.body.address,
    reach(request, "orders.edit"),
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.OrderEdited,
      targetType: AuditTargetType.Order,
      targetId: order.id,
      metadata: { change: "address" },
    },
    request.log,
  );
  return reply
    .code(200)
    .send({ order: toOrderDTO(order), settlement: await settlementOfOrder(order) });
}
