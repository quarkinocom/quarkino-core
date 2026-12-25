import {
  listPaymentTransactionsForAdmin,
  type AdminTransactionFilters,
  type PaymentRowsReach,
} from "../../repositories/payments/payment-transaction.repository.js";
import type { PaymentTransaction } from "../../generated/prisma/client.js";
import { transactionListContract } from "../../models/payments/offline-payment.schemas.js";
import { listDateContext } from "../settings/report-settings.js";
import { pageMeta } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { resolveAdminActors, unknownActor, type ActorRef } from "../actor/actor.js";

/**
 * The admin transactions grid (M29 T29.25d) — a read-only, filtered, paginated
 * view of the payment ledger, the Quark "transactions" page's twin. Every field
 * is safe for an operator's eyes: a `PaymentTransaction` carries no credentials
 * (those live on the payment method, encrypted), only what a payment IS.
 */

const TERMINAL = new Set(["PENDING", "CLAIMED", "CONFIRMED", "FAILED", "CANCELLED"]);

export interface AdminTransactionListQuery extends ListQueryInput {
  trackingCode?: string;
  providerKey?: string;
  status?: string;
  relatedType?: string;
  /** The payable kind: the name `relatedType` goes by since M81 T81.8. */
  kind?: string;
  /** The payments of one thing (#131): its id, with `kind` naming what it is. */
  relatedId?: string;
  /** The payments of one order (#131): `relatedId` with the kind `order`. */
  orderId?: string;
  /** Only what an operator must look at: a mismatched amount, an undeclared kind. */
  opsFlag?: string;
  amountMin?: number;
  amountMax?: number;
  createdFrom?: string;
  createdTo?: string;
  page?: number;
  pageSize?: number;
}

export interface AdminTransactionDTO {
  id: string;
  trackingCode: string | null;
  providerKey: string;
  direction: string;
  amountMinor: number;
  currencyCode: string;
  status: string;
  providerRef: string | null;
  bankRef: string | null;
  relatedType: string | null;
  relatedId: string | null;
  userId: string | null;
  /** The account behind the transaction, resolved (#545). */
  user: ActorRef | null;
  receiptAssetId: string | null;
  reason: string | null;
  /** Whose money it is; null is the instance's. */
  organizationId: string | null;
  /** The payment method the payer chose, where one was named. */
  methodKey: string | null;
  /** What must be looked at before it can settle: a message key, or null. */
  opsFlag: string | null;
  createdAt: string;
  claimedAt: string | null;
  confirmedAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
}

function toDTO(t: PaymentTransaction, actors: ReadonlyMap<string, ActorRef>): AdminTransactionDTO {
  return {
    id: t.id,
    trackingCode: t.trackingCode,
    providerKey: t.providerKey,
    direction: t.direction,
    amountMinor: t.amountMinor,
    currencyCode: t.currencyCode,
    status: t.status,
    providerRef: t.providerRef,
    bankRef: t.bankRef,
    relatedType: t.relatedType,
    relatedId: t.relatedId,
    organizationId: t.organizationId,
    userId: t.userId,
    user: t.userId ? (actors.get(t.userId) ?? unknownActor(t.userId)) : null,
    receiptAssetId: t.receiptAssetId,
    reason: t.reason,
    methodKey: t.methodKey,
    opsFlag: t.opsFlag,
    createdAt: t.createdAt.toISOString(),
    claimedAt: t.claimedAt ? t.claimedAt.toISOString() : null,
    confirmedAt: t.confirmedAt ? t.confirmedAt.toISOString() : null,
    failedAt: t.failedAt ? t.failedAt.toISOString() : null,
    cancelledAt: t.cancelledAt ? t.cancelledAt.toISOString() : null,
  };
}

/** A `YYYY-MM-DD` or ISO string → Date, or undefined when unparseable/absent. */
export interface AdminTransactionListResult {
  transactions: AdminTransactionDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export async function listTransactionsForAdmin(
  query: AdminTransactionListQuery,
  /** Whose payments they are shown (#222). */
  inReach: PaymentRowsReach,
  /** Kinds this operator is not shown (M81 T81.8): another desk's. */
  hiddenKinds: readonly string[] = [],
): Promise<AdminTransactionListResult> {
  // The context is only built when the request declares a calendar — one
  // settings read saved on every plain list. Dropping this line entirely would
  // not fail open: the contract throws on a calendar request without a context.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = transactionListContract.resolve(query, dateContext);
  const filters: AdminTransactionFilters = {
    ...(query.trackingCode ? { trackingCode: query.trackingCode.trim() } : {}),
    ...(query.providerKey ? { providerKey: query.providerKey } : {}),
    // An unknown status word simply doesn't filter, rather than 400-ing the grid.
    ...(query.status && TERMINAL.has(query.status)
      ? { status: query.status as PaymentTransaction["status"] }
      : {}),
    // `orderId` is `relatedId` with the kind `order` unless the caller names a kind.
    ...((query.kind ?? query.relatedType ?? (query.orderId ? "order" : undefined))
      ? { relatedType: query.kind ?? query.relatedType ?? "order" }
      : {}),
    ...((query.orderId ?? query.relatedId) ? { relatedId: query.orderId ?? query.relatedId } : {}),
    ...(query.opsFlag ? { opsFlag: query.opsFlag } : {}),
    inReach,
    ...(hiddenKinds.length > 0 ? { excludeRelatedTypes: hiddenKinds } : {}),
    ...(query.amountMin !== undefined ? { amountMin: query.amountMin } : {}),
    ...(query.amountMax !== undefined ? { amountMax: query.amountMax } : {}),
    listFilter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  };
  const { rows, total } = await listPaymentTransactionsForAdmin(filters);
  const actors = await resolveAdminActors(rows.map((row) => row.userId));
  return {
    transactions: rows.map((row) => toDTO(row, actors)),
    ...pageMeta(total, page),
  };
}
