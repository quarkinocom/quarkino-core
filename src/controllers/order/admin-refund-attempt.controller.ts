import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditAction, recordAudit } from "../../services/audit/audit.service.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import {
  listAttemptsNeedingDecision,
  resolveRefundAttempt,
  type ResolvableAttempt,
  type RefundResolutionOutcome,
} from "../../services/order/refund-resolution.service.js";
import { refundAttemptListContract } from "../../models/order/refund-attempt.schemas.js";
import { pageMeta } from "../../utils/pagination.js";
import { listDateContext } from "../../services/settings/report-settings.js";

/**
 * The refund-attempt desk (M68 T68.2, #678).
 *
 * Two endpoints, and the first is not a convenience on top of the second: a
 * resolution surface nobody can find is one nobody uses, and #678 exists
 * precisely because the stuck attempts were invisible until somebody complained
 * about a refund they could not issue.
 */

export interface RefundAttemptQueueQuery {
  stalePendingMinutes?: number;
  /** The contract reads its own keys off the querystring; ajv has already
   *  validated the closed set. */
  [key: string]: unknown;
}

export interface ResolveRefundAttemptBody {
  outcome: RefundResolutionOutcome;
  note: string;
  refundRef?: string;
}

/**
 * 🔒 The acting organisation, and the reach the actor's grants give.
 *
 * `OrderRefundAttempt` is scoped through its parent `Order`, so it carries no
 * organisation column and neither fail-closed registry examines a read of it
 * (#688). Both handlers therefore take their narrowing from here rather than
 * from anywhere convenient, and it is asserted by a two-organisation case in
 * the endpoint bundle rather than left to a guard that does not look.
 */
function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    organizationId: admin.organization?.id ?? ROOT_ORGANIZATION_ID,
    // The ORGANISATION reach, not the record scope: an operator holding
    // `orders.list:all_orgs` legitimately reads every tenant's attempts.
    orgScope: orgScopeFor(admin.grants, "orders.list"),
  };
}

/** The shape an operator reads. Deliberately not the row. */
function toDTO(attempt: ResolvableAttempt) {
  return {
    id: attempt.id,
    orderId: attempt.orderId,
    orderNumber: attempt.order.orderNumber,
    outcome: attempt.outcome,
    amountMinor: attempt.amountMinor,
    currency: attempt.currencyCode,
    providerKey: attempt.providerKey,
    // `refundRef` is here and the payment's `providerRef` and the idempotency
    // key are not. What the gateway called its own refund is what an operator
    // quotes to the gateway (#677 AC 7); what we SENT is our arrangement with
    // it, and putting it on a screen invites it into a support email.
    refundRef: attempt.refundRef,
    refundRefSource: attempt.refundRefSource,
    failureReason: attempt.failureReason,
    claimedAt: attempt.claimedAt.toISOString(),
    answeredAt: attempt.answeredAt?.toISOString() ?? null,
    resolvedAt: attempt.resolvedAt?.toISOString() ?? null,
    resolvedByActorId: attempt.resolvedByActorId,
    resolutionNote: attempt.resolutionNote,
  };
}

export async function getRefundAttemptQueue(
  request: FastifyRequest<{ Querystring: RefundAttemptQueueQuery }>,
  reply: FastifyReply,
) {
  // The shared CONTRACT, so the sort allow-list and the date bounds are the
  // instance's rather than this endpoint's opinion — and an unparseable date is
  // refused rather than silently dropped (#544).
  const dateContext =
    request.query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = refundAttemptListContract.resolve(request.query, dateContext);
  const minutes = request.query.stalePendingMinutes;
  const { rows, total } = await listAttemptsNeedingDecision({
    ...actor(request),
    filter: where,
    ...(minutes !== undefined ? { staleBefore: new Date(Date.now() - minutes * 60_000) } : {}),
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return reply.code(200).send({ attempts: rows.map(toDTO), ...pageMeta(total, page) });
}

export async function postResolveRefundAttempt(
  request: FastifyRequest<{ Params: { id: string }; Body: ResolveRefundAttemptBody }>,
  reply: FastifyReply,
) {
  const { id, organizationId, orgScope } = actor(request);
  const attempt = await resolveRefundAttempt({
    attemptId: request.params.id,
    outcome: request.body.outcome,
    note: request.body.note,
    ...(request.body.refundRef ? { refundRef: request.body.refundRef } : {}),
    // The operator comes from the SESSION and is never accepted from the
    // caller — the `handover` precedent. Who decided is the load-bearing half
    // of the record.
    actorId: id,
    organizationId,
    orgScope,
  });
  await recordAudit(
    {
      actorId: id,
      action: AuditAction.RefundAttemptResolve,
      targetType: "refund_attempt",
      targetId: attempt.id,
      metadata: {
        orderId: attempt.orderId,
        outcome: attempt.outcome,
        amountMinor: attempt.amountMinor,
        currency: attempt.currencyCode,
        reason: request.body.note,
      },
    },
    request.log,
  );
  return reply.code(200).send({ attempt: toDTO(attempt) });
}
