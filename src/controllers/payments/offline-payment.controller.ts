import { adminAccess } from "../../services/authz/admin-access.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AdminIdentity } from "../../plugins/auth.plugin.js";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { isServableToAuthorised } from "../../services/media/scan/resolution.js";
import {
  kindsHiddenFrom,
  receiptAtTheDesk,
  rejectAtTheDesk,
  rowsInReach,
  worksTheQueue,
  type DeskReviewer,
} from "../../services/payments/payment-settlement.service.js";
import { confirmOrAskAgain } from "../../services/payments/payment-recheck.service.js";
import {
  listTransactionsForAdmin,
  type AdminTransactionListQuery,
} from "../../services/payments/payment-transaction-admin.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { ForbiddenError, NotFoundError, ServiceUnavailableError } from "../../utils/app-error.js";
import { safeFilename } from "../media/media.controller.js";
import { reasonReader } from "./payment-reason.js";

/**
 * The operator's side of a payment transaction: the queue, confirming or
 * refusing a receipt, and reading one. The customer's claim is made at
 * `/me/payments` (`my-payments.controller.ts`) or, for an order, at the shop's
 * own routes (`controllers/checkout/offline-payment.controller.ts`).
 */

/**
 * The operator, as the desk asks about one. The reach is the permission's own,
 * so each kind is checked with the reach its desk was granted with (#1110).
 */
function reviewerOf(admin: AdminIdentity): DeskReviewer {
  return {
    adminUserId: admin.id,
    capabilities: admin.capabilities,
    grants: admin.grants,
    reachFor: (permission) => adminAccess(admin, permission),
  };
}

/**
 * The route's guard (M81 T81.8): the queue is worked by a holder of
 * `payments:review` and by a holder of the permission of a kind with a desk of
 * its own (an order's is `orders.*`). Which payment each may then act on is
 * decided per payment, by its kind, in the service.
 */
export function requireQueueAccess(what: "read" | "act") {
  // Async so Fastify awaits it as a hook; the answer is already in hand.
  // eslint-disable-next-line @typescript-eslint/require-await
  return async function (request: FastifyRequest): Promise<void> {
    const admin = request.adminUser;
    if (!admin || !worksTheQueue(admin, what)) {
      throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
    }
  };
}

export async function getAdminTransactions(
  request: FastifyRequest<{ Querystring: AdminTransactionListQuery }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const result = await listTransactionsForAdmin(
    request.query,
    rowsInReach(reviewerOf(admin)),
    kindsHiddenFrom(admin),
  );
  const read = await reasonReader(request);
  const transactions = result.transactions.map((item) => ({ ...item, reason: read(item.reason) }));
  return reply.header("cache-control", "private, no-store").send({ ...result, transactions });
}

/**
 * Confirming a bank receipt (#987).
 *
 * The two things this handler did not do, and it settles money.
 *
 * It passed no actor, so the order was driven to paid as `{ kind: "system" }` —
 * and `permitted()` grants the system every transition, so the workflow's own
 * `requiredCapability` on the settling move was never put to the person
 * clicking. And it recorded no audit, though `request.user.userId` was already
 * in scope and the sibling in this directory has always written one.
 *
 * The actor is `operator`, not `admin`: the operator confirmed a RECEIPT and
 * the workflow chose the state. `settle_payment` is `allowAdmin: false` on
 * purpose — no admin route may declare an order paid off a list — and an
 * `admin` actor here would have to flip that, re-opening by hand the door #930
 * shut.
 */
export async function postConfirmTransaction(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const { transaction, changed } = await confirmOrAskAgain(
    request.params.id,
    reviewerOf(request.adminUser!),
  );
  // Audited by the call that settled, never on a repeat or a lost race (F-531).
  if (changed)
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.PaymentTransactionConfirmed,
        targetType: AuditTargetType.PaymentTransaction,
        targetId: transaction.id,
        metadata: {
          status: transaction.status,
          relatedType: transaction.relatedType,
          relatedId: transaction.relatedId,
          amountMinor: transaction.amountMinor,
        },
      },
      request.log,
    );
  return reply.code(200).send({ transaction: { id: transaction.id, status: transaction.status } });
}

/** Refusing one. The same two omissions, and the same repair (#987). */
export async function postRejectTransaction(
  request: FastifyRequest<{ Params: { id: string }; Body: { reason?: string | null } }>,
  reply: FastifyReply,
) {
  const { transaction, changed } = await rejectAtTheDesk(
    request.params.id,
    reviewerOf(request.adminUser!),
    request.body?.reason ?? null,
  );
  if (changed)
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.PaymentTransactionRejected,
        targetType: AuditTargetType.PaymentTransaction,
        targetId: transaction.id,
        metadata: {
          status: transaction.status,
          relatedType: transaction.relatedType,
          relatedId: transaction.relatedId,
          // The REASON is recorded: "why was this customer's transfer refused" is
          // the question asked of a rejection months later. The row keeps it in
          // its own `reason` as well.
          reason: request.body?.reason ?? null,
        },
      },
      request.log,
    );
  return reply.code(200).send({ transaction: { id: transaction.id, status: transaction.status } });
}

/**
 * The receipt a payer sent, for the operator who may review that payment
 * (M81 T81.8). It is a private asset: the public media proxy never serves it,
 * and this is the one door to its bytes. Forced to a download under a locked
 * policy, because it is a file somebody outside the instance chose.
 */
export async function getTransactionReceipt(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const { receiptAssetId } = await receiptAtTheDesk(
    request.params.id,
    reviewerOf(request.adminUser!),
  );
  const asset = await findAssetById(receiptAssetId);
  // The operator may see this FILE. That says nothing about the bytes: an
  // infected receipt is not made safe by its reader being authorised, so the
  // scan's verdict still applies and only the privacy half is waived.
  if (!asset || !isServableToAuthorised(asset)) {
    throw new NotFoundError({ messageKey: "payments.receipt_not_found" });
  }
  const object = await storageForTarget(asset.storageTarget).getObject(asset.storageKey);
  // #158 F: every time an operator opens somebody's private file is on record.
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.PaymentReceiptOpened,
      targetType: AuditTargetType.PaymentTransaction,
      targetId: request.params.id,
      metadata: { assetId: asset.id },
    },
    request.log,
    // A payer's paper is not opened off the record: no row, no bytes.
    () => {
      object.body.destroy();
      return new ServiceUnavailableError({ messageKey: "payments.receipt_not_recorded" });
    },
  );
  return reply
    .header("Content-Disposition", `attachment; filename="${safeFilename(asset.originalName)}"`)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Security-Policy", "default-src 'none'; sandbox")
    .header("Cache-Control", "private, no-store")
    .type(object.contentType ?? asset.mimeType)
    .send(object.body);
}
