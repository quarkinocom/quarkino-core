import type { PaymentTransaction } from "../../generated/prisma/client.js";
import {
  findPaymentMethodsByKeys,
  listActivePaymentMethods,
} from "../../repositories/payments/payment-method.repository.js";
import {
  findConfirmedIncomingWaysFor,
  findLatestPaymentTransactionsFor,
  findPaymentTransactionById,
  findPaymentTransactionByProviderRef,
  listPaymentTransactionsOf,
} from "../../repositories/payments/payment-transaction.repository.js";
import type { PayActor } from "../../modules/payments/public/payables.js";
import { ConflictError } from "../../utils/app-error.js";
import {
  cursorPage,
  resolveCursor,
  type CursorPage,
  type CursorRequest,
} from "../../utils/cursor.js";
import { payableKind } from "./payable-registry.js";
import { ownPayment } from "./payment-receipt.service.js";
import { isApplied, settle } from "./payment-settlement.service.js";
import { methodLabel } from "./payment-start.service.js";
import { paymentFailureOf, type PaymentFailure } from "./payment-failure.js";
import { getPaymentProvider } from "./providers/registry.js";
import { isMethodConfigured } from "./payment-method.service.js";

/**
 * A person's own payments (M81 T81.8): what `GET /me/payments` lists, what one
 * of them reads as, and the two things a payer does to one besides paying it.
 */

/** One payment, as the person who made it reads it. No bank reference and no gateway id. */
export interface PaymentRecord {
  transactionId: string;
  trackingCode: string;
  status: PaymentTransaction["status"];
  amountMinor: number;
  currencyCode: string;
  method: { key: string; label: string };
  /** What it is for: the payable kind and the record's id. */
  payable: { kind: string; id: string } | null;
  /** True while a receipt or a bank reference is what would move it on. */
  awaitingReceipt: boolean;
  /** How to pay, for an offline method: the bank details an operator wrote. */
  instructions: string | null;
  /** Why an operator refused it, where one did: what the payer is told. */
  rejectionReason: string | null;
  createdAt: string;
  claimedAt: string | null;
  confirmedAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
}

export async function toPaymentRecord(transaction: PaymentTransaction): Promise<PaymentRecord> {
  // Trashed or not (F-168): a payment made through a method still names it, and
  // its payer still reads its instructions and may still send a receipt.
  const [method = null] = transaction.methodKey
    ? await findPaymentMethodsByKeys([transaction.methodKey])
    : [];
  return recordOf(transaction, method);
}

/** A way money moved, as its payer reads it: the method's key and its name. */
export interface PaymentWay {
  key: string;
  /** Whose gateway carried it: the method's own key for money taken by hand. */
  providerKey: string;
}

/**
 * The ways the money of each of several records came in, by the record's id,
 * oldest first: one read for the whole page. A way is the method that took it
 * when one is on record, else the gateway or the hand that did.
 */
export async function incomingPaymentWaysFor(
  relatedType: string,
  relatedIds: readonly string[],
): Promise<Map<string, PaymentWay[]>> {
  const ways = new Map<string, PaymentWay[]>();
  for (const row of await findConfirmedIncomingWaysFor(relatedType, relatedIds)) {
    const list = ways.get(row.relatedId) ?? [];
    list.push({ key: row.methodKey ?? row.providerKey, providerKey: row.providerKey });
    ways.set(row.relatedId, list);
  }
  return ways;
}

/**
 * The name of each of `keys`, in one read: the shop's method of that key, else
 * the gateway of that key, else none (an empty string), as a payment's method
 * is named.
 */
export async function paymentWayNames(keys: readonly string[]): Promise<Map<string, string>> {
  const distinct = [...new Set(keys)];
  const methods = new Map(
    (distinct.length > 0 ? await findPaymentMethodsByKeys(distinct) : []).map((m) => [m.key, m]),
  );
  return new Map(
    distinct.map((key) => [key, methodLabel(methods.get(key) ?? null, getPaymentProvider(key))]),
  );
}

/**
 * The latest payment of each of several records of one kind, by the record's
 * id, as their payer reads it: one read of the attempts and one of their
 * methods for the whole page. A record with no attempt is absent. `failure` is
 * why the attempt ended without paying, null for one that is open or paid.
 */
export async function latestPaymentRecordsFor(
  relatedType: string,
  relatedIds: readonly string[],
): Promise<Map<string, PaymentRecord & { failure: PaymentFailure | null }>> {
  const latest = await findLatestPaymentTransactionsFor(relatedType, relatedIds);
  const keys = [
    ...new Set([...latest.values()].flatMap((tx) => (tx.methodKey ? [tx.methodKey] : []))),
  ];
  const methods = new Map(
    (keys.length > 0 ? await findPaymentMethodsByKeys(keys) : []).map((m) => [m.key, m]),
  );
  const records = new Map<string, PaymentRecord & { failure: PaymentFailure | null }>();
  for (const [id, tx] of latest) {
    const method = tx.methodKey ? (methods.get(tx.methodKey) ?? null) : null;
    records.set(id, {
      ...recordOf(tx, method),
      failure: paymentFailureOf(tx, isOfflineAttempt(tx, method)),
    });
  }
  return records;
}

const isOfflineAttempt = (
  transaction: PaymentTransaction,
  method: { isOffline: boolean } | null,
): boolean => (method ? method.isOffline : transaction.providerKey === "offline");

function recordOf(
  transaction: PaymentTransaction,
  method: Awaited<ReturnType<typeof findPaymentMethodsByKeys>>[number] | null,
): PaymentRecord {
  const offline = isOfflineAttempt(transaction, method);
  const open = transaction.status === "PENDING" || transaction.status === "CLAIMED";
  return {
    transactionId: transaction.id,
    trackingCode: transaction.trackingCode ?? "",
    status: transaction.status,
    amountMinor: transaction.amountMinor,
    currencyCode: transaction.currencyCode,
    method: {
      key: method?.key ?? transaction.providerKey,
      label: methodLabel(method, getPaymentProvider(transaction.providerKey)),
    },
    payable:
      transaction.relatedType && transaction.relatedId
        ? { kind: transaction.relatedType, id: transaction.relatedId }
        : null,
    awaitingReceipt: offline && open,
    instructions: offline && open ? (method?.description ?? null) : null,
    rejectionReason: transaction.status === "FAILED" ? transaction.reason : null,
    createdAt: transaction.createdAt.toISOString(),
    claimedAt: transaction.claimedAt?.toISOString() ?? null,
    confirmedAt: transaction.confirmedAt?.toISOString() ?? null,
    failedAt: transaction.failedAt?.toISOString() ?? null,
    cancelledAt: transaction.cancelledAt?.toISOString() ?? null,
  };
}

/** One of the actor's own payments, or null: another person's is not found. */
export async function findOwnPayment(
  transactionId: string,
  actor: PayActor,
): Promise<PaymentRecord | null> {
  const transaction = await findPaymentTransactionById(transactionId);
  if (!transaction || transaction.direction !== "IN") return null;
  if (actor.userId === null || transaction.userId !== actor.userId) return null;
  return toPaymentRecord(transaction);
}

const MY_LIST = "me.payments";
const STATUSES = new Set(["PENDING", "CLAIMED", "CONFIRMED", "FAILED", "CANCELLED"]);

export interface MyPaymentsQuery extends CursorRequest {
  status?: string;
  kind?: string;
}

/** The person's payments, newest first, by cursor. */
export async function listOwnPayments(
  userId: string,
  query: MyPaymentsQuery,
): Promise<CursorPage<PaymentRecord>> {
  const resolved = resolveCursor(MY_LIST, query);
  const rows = await listPaymentTransactionsOf({
    userId,
    ...(query.status && STATUSES.has(query.status)
      ? { status: query.status as PaymentTransaction["status"] }
      : {}),
    ...(query.kind ? { relatedType: query.kind } : {}),
    after: resolved.after
      ? { key: new Date(String(resolved.after.key)), id: resolved.after.id }
      : null,
    take: resolved.take,
  });
  const page = cursorPage(MY_LIST, rows, resolved, (row) => ({ key: row.createdAt, id: row.id }));
  return { ...page, items: await Promise.all(page.items.map(toPaymentRecord)) };
}

/**
 * The payer withdraws a payment of their own that has not settled. It goes
 * through the settlement like every other ending, so what it was for is told
 * (an order goes back to payable, a top-up is closed). One already settled is
 * refused: money that arrived is not undone by its payer.
 */
export async function cancelOwnPayment(
  transactionId: string,
  actor: PayActor,
): Promise<PaymentRecord> {
  const transaction = await ownPayment(transactionId, actor);
  if (transaction.status === "CANCELLED") return toPaymentRecord(transaction); // idempotent
  if (transaction.status !== "PENDING" && transaction.status !== "CLAIMED") {
    throw new ConflictError({ messageKey: "payments.not_cancellable" });
  }
  const settled = await settle(transaction.id, "CANCELLED", { source: "payer-cancel" });
  // It settled another way between the read and the write: the same refusal.
  if (settled.transaction.status !== "CANCELLED") {
    throw new ConflictError({ messageKey: "payments.not_cancellable" });
  }
  return toPaymentRecord(settled.transaction);
}

/** A payment method, as a payer chooses among them. Never a credential. */
export interface PayableMethod {
  id: string;
  key: string;
  title: string;
  displayTitle: string | null;
  providerKey: string;
  isOffline: boolean;
  logoAssetId: string | null;
}

/**
 * The enabled methods that can take a payment in `currencyCode`: not trashed,
 * provider still registered and able to settle the currency, and either
 * currency-agnostic or listing it. With `payableKind`, none for a kind nobody
 * here declares: nothing of that kind can be paid for at all.
 */
export async function listPayableMethods(input: {
  currencyCode: string;
  payableKind?: string | null;
}): Promise<PayableMethod[]> {
  if (input.payableKind && !payableKind(input.payableKind)) return [];
  const code = input.currencyCode.toUpperCase();
  return (await listActivePaymentMethods())
    .filter((m) => m.enabled)
    .filter((m) => {
      const provider = getPaymentProvider(m.providerKey);
      return isMethodConfigured(m, provider) && provider?.supportsCurrency?.(code) !== false;
    })
    .filter((m) => m.currencyCodes.length === 0 || m.currencyCodes.includes(code))
    .map((m) => ({
      id: m.id,
      key: m.key,
      title: m.title,
      displayTitle: m.displayTitle,
      providerKey: m.providerKey,
      isOffline: m.isOffline,
      logoAssetId: m.logoAssetId,
    }));
}

export interface RelayedConfirmation {
  readonly providerKey: string;
  /** The reference the other party names: what `PaymentSession.next.reference` carried. */
  readonly providerRef: string;
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly bankRef?: string | null;
  /**
   * The other party's own id of the charge that paid (review P3). One charge
   * confirms one attempt: a charge already used for another settles nothing.
   */
  readonly chargeId?: string | null;
}

/**
 * A confirmation that reached a module and not a webhook of ours (a
 * messenger's invoice the module's own handler was told of). The module
 * relays what the other party said, and it is settled like every other
 * confirmation: compared with the attempt's amount, written once.
 *
 * `found: false` for a reference this ledger does not know, or one that is
 * another provider's: nothing is written.
 *
 * `applied` is what the module may tell the payer (review P2): true only
 * where the attempt is confirmed AND what it paid for took the money, now or
 * on an earlier delivery of the same notice. Where it is false the settlement
 * has already marked the attempt and told the operators, and `unapplied`
 * carries why when this call is the one that found out.
 */
export async function confirmByRelay(input: RelayedConfirmation): Promise<{
  found: boolean;
  changed: boolean;
  mismatch: boolean;
  applied: boolean;
  unapplied: string | null;
}> {
  const transaction = await findPaymentTransactionByProviderRef(input.providerRef);
  if (!transaction || transaction.providerKey !== input.providerKey) {
    return { found: false, changed: false, mismatch: false, applied: false, unapplied: null };
  }
  const settled = await settle(transaction.id, "CONFIRMED", {
    by: { kind: "relay" },
    amountMinor: input.amountMinor,
    currencyCode: input.currencyCode,
    bankRef: input.bankRef ?? null,
    ...(input.chargeId ? { chargeId: input.chargeId } : {}),
    source: `payment-relay:${input.providerKey}`,
  });
  return {
    found: true,
    changed: settled.changed,
    mismatch: settled.mismatch,
    applied: isApplied(settled.transaction),
    unapplied: settled.unapplied,
  };
}
