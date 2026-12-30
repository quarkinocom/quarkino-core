import { prisma } from "../../database/prisma.js";
import { speaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import { permissionGranted } from "../authz/catalog.js";
import { logger } from "../../lib/logger.js";
import {
  clearPaymentTransactionFlag,
  findPaymentTransactionByCharge,
  findPaymentTransactionById,
  findPaymentTransactionByProviderRef,
  flagPaymentTransaction,
  isChargeAlreadyUsed,
  settlePaymentTransactionInTx,
  type PaymentRowsReach,
} from "../../repositories/payments/payment-transaction.repository.js";
import type {
  ClosedPayment,
  ConfirmedPayment,
  PayableKind,
  PaymentNotApplied,
  SettlementContext,
} from "../../modules/payments/public/payables.js";
import type { PaymentActor } from "../../modules/payments/public/points.js";
import type { PaymentTransaction } from "../../generated/prisma/client.js";
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { payableKind, payableKinds } from "./payable-registry.js";
import { RECHECK_UNRESOLVED_FLAG } from "./payment-failure.js";
import { awaitsReceipt } from "./payment-receipt.service.js";
import {
  notifyOpsOfMismatch,
  notifyOpsOfReview,
  notifyPayerOfConfirmation,
  notifyPayerOfRejection,
} from "./payment-notify.js";

/**
 * Settling a payment attempt (M29 T29.25; one function since M81 T81.8).
 *
 * `settle` is the only writer of a terminal status (D81.6). A gateway's
 * webhook, a browser's return, an operator's confirmation of a receipt and a
 * module relaying another party's notice all end here, so each carries a
 * payment onto what it paid for the same way, once, and each is compared with
 * what the attempt asked for before anything is written.
 *
 * What it paid for is not this module's. The transaction names a payable kind
 * in `relatedType` (D81.5), a module declares the kind, and the kind is told
 * in the transaction that writes the status. Until 2.0.0 this file branched on
 * two strings, and only one caller took the second branch.
 *
 * ## Money that arrived is never dropped (the review of M81, P1 to P6)
 *
 * A confirmation is somebody saying the money is here. It ends in one of two
 * ways and never in silence: what it paid for is told, or the attempt is
 * marked for an operator (`opsFlag`) and the operators are told
 * (`payments.amount_mismatch`, `payments.needs_review`).
 *
 * ## Which evidence moves a closed attempt, and why
 *
 * | The attempt is         | A gateway's or a relay's confirmation | An operator's confirmation |
 * | ---------------------- | ------------------------------------- | -------------------------- |
 * | PENDING, CLAIMED       | confirms                              | confirms                   |
 * | FAILED, CANCELLED      | **confirms** (review P2)              | refused, 409               |
 * | CONFIRMED              | nothing: it is the same news twice    | nothing                    |
 *
 * A gateway's confirmation is a report of a fact outside this system: it
 * holds the money. Nothing that closed the attempt here (the payer's cancel,
 * a return read before the payer paid, a timeout, an operator's refusal)
 * makes that untrue, and leaving the row closed leaves the money at the
 * gateway with nothing to show for it. An operator's confirmation is not a
 * fact of that kind, it is a decision about a receipt, and a refusal is the
 * same decision already made: one operator does not overturn another's by
 * pressing the other button, they ask the payer to pay again. A relay is a
 * gateway's word carried by a module (a messenger's notice), and is held to
 * what a gateway's is.
 *
 * The amount is compared first in every row of the table, so a closed attempt
 * is reopened only by a confirmation for exactly what it asked.
 */

/** `PaymentTransaction.opsFlag` of a confirmation that named another amount or currency. */
export const AMOUNT_MISMATCH_FLAG = "payments.amount_mismatch";
/** `PaymentTransaction.opsFlag` of an attempt settled while nobody declared its kind. */
export const KIND_UNDECLARED_FLAG = "payments.kind_undeclared";
/**
 * `PaymentTransaction.opsFlag` of money that arrived and that the record did
 * not take (review P2): paid already by another payment, gone, or past
 * paying. The attempt is CONFIRMED, because the money is here.
 */
export const NOT_APPLIED_FLAG = "payments.not_applied";
/**
 * `PaymentTransaction.opsFlag` of money that arrived and that the record's own
 * rule REFUSED (review P4): the wallet's ceiling, a frozen wallet. The
 * confirmation was rolled back with the refusal, so the attempt is as it was,
 * as for a mismatch; the mark is taken off when a later confirmation applies.
 */
export const APPLY_REFUSED_FLAG = "payments.apply_refused";
/**
 * `PaymentTransaction.opsFlag` of an attempt that is CONFIRMED while what
 * follows the confirmation outside its transaction threw (review P6): an
 * order's drive to paid. The money is recorded and the record may not have
 * moved. The next delivery of the same confirmation takes the mark off and
 * gives it another turn.
 */
export const FOLLOW_UP_FAILED_FLAG = "payments.follow_up_failed";
/** An attempt the re-check closed with no answer from the gateway (`payment-recheck.service.ts`). */
export { RECHECK_UNRESOLVED_FLAG };
/**
 * `PaymentTransaction.opsFlag` of a confirmation that named a gateway's charge
 * which had already paid ANOTHER attempt (review P3). Nothing was settled: the
 * attempt is as it was.
 */
export const CHARGE_REUSED_FLAG = "payments.charge_reused";
/**
 * `PaymentTransaction.opsFlag` of a confirmed attempt for which the gateway
 * then reported a SECOND, different charge (review P3): the payer was charged
 * twice for one attempt, and the second charge has no attempt of its own.
 */
export const SECOND_CHARGE_FLAG = "payments.second_charge";
/**
 * `PaymentTransaction.opsFlag` of a payment its payer disputes with their bank
 * (#338): the gateway holds the money back until the bank decides, and the
 * shop answers it at the gateway.
 */
export const DISPUTED_FLAG = "payments.disputed";
/** `PaymentTransaction.opsFlag` of a dispute the shop lost: the payer has the money back. */
export const DISPUTE_LOST_FLAG = "payments.dispute_lost";

/**
 * The capability of the payments queue for what is not an order's, and the two
 * permissions it expands to (`authz/legacy-aliases.ts`): reading the queue,
 * and confirming or refusing a payment whose kind names no permission of its
 * own. The guards ask the permissions, as every other desk's do.
 */
export const PAYMENTS_REVIEW = "payments:review";
export const PAYMENTS_LIST = "payments.list";
export const PAYMENTS_PROCESS = "payments.process";

/**
 * The operator at the desk (#987).
 *
 * Confirming and refusing a receipt settle money, and both used to take
 * nothing: the order's own event recorded that the SYSTEM confirmed the
 * receipt, and no `AuditLog` row was written at all — while the payment-link
 * controller has always audited its writes. The capabilities travel with the
 * id because the order workflow's `permitted()` has a question for them: see
 * `PaymentActor`'s `operator`.
 */
export interface OfflineDeskOperator {
  adminUserId: string;
  capabilities: ReadonlySet<string>;
}

/** Who says the money arrived, and what they say arrived. */
export interface ConfirmationEvidence {
  readonly by: ConfirmedPayment["confirmedBy"];
  /**
   * The amount and the currency the confirming party reports, in the
   * currency's minor units. Null where it reported none, which is not the
   * attempt's amount either: a confirmation that cannot say how much is not
   * believed. An operator approving a receipt is evidence of the attempt's own
   * amount, and passes that.
   */
  readonly amountMinor: number | null;
  readonly currencyCode: string | null;
  /** Where it came from, for the record: `payment-webhook:<provider>`, `offline-confirm`. */
  readonly source: string;
  readonly bankRef?: string | null;
  /**
   * The gateway's own id of the charge that paid, where it names one apart
   * from the attempt's reference (review P3): a messenger's charge id. One
   * charge confirms one attempt per provider; a confirmation naming a charge
   * that already paid another attempt settles nothing and is marked.
   */
  readonly chargeId?: string | null;
  /** The operator at the desk, where one decided it (#987). */
  readonly operator?: OfflineDeskOperator;
}

/** Who says it did not, and why. */
export interface ClosureEvidence {
  readonly source: string;
  /** What the payer is shown, where a person refused it. */
  readonly reason?: string | null;
  readonly bankRef?: string | null;
  readonly operator?: OfflineDeskOperator;
}

export interface SettleResult {
  transaction: PaymentTransaction;
  /** True when THIS call moved the attempt to its terminal status. */
  changed: boolean;
  /** True when a confirmation was refused because its amount or currency was not the attempt's. */
  mismatch: boolean;
  /**
   * Why the money was not applied, where THIS call found out: it confirmed
   * the attempt and what it paid for did not take it (review P2, the attempt
   * is marked {@link NOT_APPLIED_FLAG}), or the charge it named had already
   * paid another attempt and nothing was settled (review P3,
   * {@link CHARGE_REUSED_FLAG}). Null otherwise. The operators were told.
   */
  unapplied: string | null;
}

/**
 * Whether a payment both arrived and was applied: what a caller may call
 * "paid" to a person. A confirmed attempt that is marked as not applied is
 * money an operator has to place or return, and nobody is told it bought
 * anything.
 */
export const isApplied = (transaction: PaymentTransaction): boolean =>
  transaction.status === "CONFIRMED" && transaction.opsFlag !== NOT_APPLIED_FLAG;

const sameCurrency = (a: string, b: string | null) =>
  b !== null && a.trim().toUpperCase() === b.trim().toUpperCase();

/** What a start the gateway refused is settled by, before the gateway's key: the attempt never began. */
export const REFUSED_START_SOURCE = "payment-start:";

/** Who is settling, as a kind's follow-on is told. */
function actorOf(evidence: { source: string; operator?: OfflineDeskOperator }): PaymentActor {
  return evidence.operator
    ? {
        kind: "operator",
        adminUserId: evidence.operator.adminUserId,
        capabilities: evidence.operator.capabilities,
        reason: evidence.source,
      }
    : // 🔒 A gateway's word genuinely IS the system: no operator is present, and
      // naming one here would be the opposite error to #987's.
      { kind: "system", reason: evidence.source };
}

/**
 * Settle one payment attempt, and tell what it paid for (D81.6).
 *
 * A confirmation is first compared with the attempt: an amount or a currency
 * that is not the attempt's leaves it open, marks it, tells ops once, and
 * calls nothing. Then the status and the kind's `onConfirmed` (or `onClosed`)
 * are written in ONE transaction. The status carries its precondition in the
 * write, so of two confirmations arriving together one waits on the row, finds
 * it settled and does nothing: `onConfirmed` runs once.
 *
 * A gateway's confirmation also settles an attempt that had ended without
 * money (the table in this file's header). It is the same conditional write,
 * so it too happens once however many times the late confirmation arrives.
 *
 * Idempotent: an already-confirmed attempt is a no-op, and `changed` says so.
 */
export function settle(
  transactionId: string,
  outcome: "CONFIRMED",
  evidence: ConfirmationEvidence,
): Promise<SettleResult>;
export function settle(
  transactionId: string,
  outcome: "FAILED" | "CANCELLED",
  evidence: ClosureEvidence,
): Promise<SettleResult>;
export async function settle(
  transactionId: string,
  outcome: "CONFIRMED" | "FAILED" | "CANCELLED",
  evidence: ConfirmationEvidence | ClosureEvidence,
): Promise<SettleResult> {
  const current = await findPaymentTransactionById(transactionId);
  if (!current) throw new NotFoundError({ messageKey: "payment.transaction_not_found" });

  if (outcome === "CONFIRMED") {
    const reported = evidence as ConfirmationEvidence;
    // 🔒 Before anything is written, and whatever the path (D81.6). The amount
    // is compared as an integer of minor units and the currency by its code: a
    // gateway that confirms 1 rial against an attempt for 10,000,000 has not
    // confirmed the attempt.
    if (
      reported.amountMinor !== current.amountMinor ||
      !sameCurrency(current.currencyCode, reported.currencyCode)
    ) {
      return refuseMismatch(current, reported);
    }
  }

  const kind = payableKind(current.relatedType);
  const relatedId = current.relatedId;
  const told = kind && relatedId ? { kind, id: relatedId } : null;
  // 🔒 Only a gateway's word reopens an attempt that ended without money
  // (review P2), and a relay is a gateway's word. An operator's does not: see
  // the table in this file's header.
  const reopen =
    outcome === "CONFIRMED" && (evidence as ConfirmationEvidence).by.kind !== "operator";

  let confirmed: ConfirmedPayment | null = null;
  let closed: ClosedPayment | null = null;
  if (outcome === "CONFIRMED") {
    confirmed = {
      transactionId: current.id,
      providerKey: current.providerKey,
      providerRef: current.providerRef ?? null,
      amountMinor: current.amountMinor,
      currencyCode: current.currencyCode,
      confirmedBy: (evidence as ConfirmationEvidence).by,
      // Read before the status moves, and only where it can still move: once
      // paid, a record owes nothing and has no expiry left to read.
      late: told && current.status !== "CONFIRMED" ? await isLate(told.kind, told.id) : false,
    };
  } else {
    const reason = (evidence as ClosureEvidence).reason?.trim();
    closed = { status: outcome, ...(reason ? { reason } : {}) };
  }

  const chargeId = confirmed ? (evidence as ConfirmationEvidence).chargeId?.trim() || null : null;

  let written: { moved: boolean; refusal: PaymentNotApplied | null };
  try {
    written = await prisma.$transaction(async (tx) => {
      const moved = await settlePaymentTransactionInTx(tx, current.id, outcome, {
        ...(evidence.bankRef !== undefined ? { bankRef: evidence.bankRef } : {}),
        ...(closed?.reason ? { reason: closed.reason } : {}),
        ...(reopen ? { reopen } : {}),
        ...(chargeId ? { providerChargeId: chargeId } : {}),
      });
      if (!moved || !told) return { moved, refusal: null };
      if (confirmed) {
        return { moved, refusal: (await told.kind.onConfirmed(tx, told.id, confirmed)) ?? null };
      }
      if (closed) await told.kind.onClosed(tx, told.id, closed);
      return { moved, refusal: null };
    });
  } catch (error) {
    // 🔒 The charge already paid another attempt (review P3): the index
    // refused the write, so the status did not move and the kind was told
    // nothing. Decided by the database and not by a read before the write, so
    // one charge presented for two attempts at once pays one.
    if (chargeId && isChargeAlreadyUsed(error)) {
      return refuseReusedCharge(current, chargeId, evidence);
    }
    // 🔒 The record refused the money by a rule of its own (review P4): the
    // ledger's ceiling was reached while the payer was at the gateway. The
    // transaction is gone, and with it everything that said a payment had
    // arrived, so it is said here, OUTSIDE it: the attempt is marked and the
    // operators are told. Then the refusal goes on to the caller as it was.
    // Swallowing it would acknowledge the delivery, and the gateway would
    // never send it again; thrown, a gateway's redelivery puts the same
    // confirmation here again, which applies if the reason has gone and
    // otherwise is refused again without a second alert.
    if (confirmed && isRecordRefusal(error)) {
      await markForReview(current, APPLY_REFUSED_FLAG, refusalReason(error), evidence);
    }
    throw error;
  }

  const settled = (await findPaymentTransactionById(current.id)) ?? current;
  if (!written.moved) {
    // The same news twice is nothing. A DIFFERENT charge for an attempt a
    // charge already paid is a second payment with no attempt of its own.
    if (
      chargeId &&
      settled.status === "CONFIRMED" &&
      settled.providerChargeId &&
      settled.providerChargeId !== chargeId
    ) {
      const transaction = await markForReview(
        settled,
        SECOND_CHARGE_FLAG,
        "The gateway reported a second charge (" +
          chargeId +
          ") for a payment that charge " +
          settled.providerChargeId +
          " had already paid.",
        evidence,
      );
      return { transaction, changed: false, mismatch: false, unapplied: null };
    }
    // 🔒 The same confirmation again, for an attempt whose follow-on FAILED
    // (review P6). What follows a confirmation runs after its commit, so it
    // can throw with the status already written, and then this is the only
    // thing that will ever come back for it: before the fix it found the
    // attempt settled and returned, and an order whose drive to paid had
    // thrown stayed unpaid for good.
    //
    // The mark is what says the first turn is over and failed, and taking it
    // off is the claim: of several deliveries arriving together one takes
    // it and drives, once. A delivery that arrives while the FIRST turn is
    // still running finds no mark and does nothing, as before; driving then
    // would be a second drive beside the first (#884).
    if (
      told &&
      confirmed &&
      settled.opsFlag === FOLLOW_UP_FAILED_FLAG &&
      (await clearPaymentTransactionFlag(settled.id, FOLLOW_UP_FAILED_FLAG))
    ) {
      const claimed = (await findPaymentTransactionById(settled.id)) ?? settled;
      const followed = await followUp(told, claimed, confirmed, evidence, true);
      // Deduped by the attempt, and owed where the first turn threw before it.
      if (!followed.unapplied)
        await tellPayer(followed.transaction, kind, evidence, confirmed, null);
      return { ...followed, changed: false, mismatch: false };
    }
    return { transaction: settled, changed: false, mismatch: false, unapplied: null };
  }

  if (confirmed && current.status !== "PENDING" && current.status !== "CLAIMED") {
    logger.warn(
      { transactionId: current.id, was: current.status, source: evidence.source },
      "a gateway confirmed a payment that had ended without money: it is confirmed",
    );
  }

  // A kind nobody here declares (its module is not enabled, or was removed):
  // the money is recorded and an operator is shown the attempt. Never dropped.
  if (current.relatedType && !kind) {
    await flagPaymentTransaction(current.id, KIND_UNDECLARED_FLAG);
    logger.error(
      { transactionId: current.id, relatedType: current.relatedType, status: outcome },
      "payment settled, and no composed module declares what it paid for",
    );
  }

  // The record did not take the money, by its own word in the transaction or
  // by what follows it: nothing more is driven and the payer is not told it
  // bought anything. The attempt is marked and the operators are told.
  if (written.refusal) {
    const reason = written.refusal.reason;
    const transaction = await markForReview(settled, NOT_APPLIED_FLAG, reason, evidence);
    return { transaction, changed: true, mismatch: false, unapplied: reason };
  }
  if (told && confirmed) {
    const followed = await followUp(told, settled, confirmed, evidence, false);
    if (followed.unapplied) return { ...followed, changed: true, mismatch: false };
  }
  if (told && closed) {
    await told.kind.afterClosed?.(told.id, closed, {
      transactionId: current.id,
      providerKey: current.providerKey,
      // A transfer has no reference either, and the order names it: only a start
      // the gateway refused was never begun.
      begun: !evidence.source.startsWith(REFUSED_START_SOURCE),
      actor: actorOf(evidence),
    });
  }

  // An earlier delivery of this confirmation was refused by the record, and
  // this one was applied: what the mark reported is over (review P4).
  // The same for a confirmation that was refused for its amount (F-532): the
  // attempt stayed open and marked, and the one that settles it ends the mark.
  let applied = settled;
  if (
    confirmed &&
    (settled.opsFlag === APPLY_REFUSED_FLAG ||
      settled.opsFlag === AMOUNT_MISMATCH_FLAG ||
      // The gateway answered after all: a late return, or an operator who asked again.
      settled.opsFlag === RECHECK_UNRESOLVED_FLAG)
  ) {
    await clearPaymentTransactionFlag(settled.id, settled.opsFlag);
    applied = (await findPaymentTransactionById(settled.id)) ?? settled;
  }

  await tellPayer(applied, kind, evidence, confirmed, closed);
  return { transaction: applied, changed: true, mismatch: false, unapplied: null };
}

/**
 * Whether what a kind threw is a REFUSAL and not a fault (review P4): an
 * error the application raised on purpose, of the kind a client is answered
 * with a 4xx. The wallet's ceiling is one. It will be thrown again for the
 * same confirmation until something about the record changes, so nobody
 * hears of the payment unless it is marked. Anything else (the database went
 * away, a deadlock, a bug) is a fault: it is not marked, because the next
 * delivery is expected to pass, and it reaches the log as every 500 does.
 */
export const isRecordRefusal = (error: unknown): error is AppError =>
  error instanceof AppError && error.statusCode >= 400 && error.statusCode < 500;

/** What an operator is shown of a refusal: its key, and the sentence it carries. No field values. */
const refusalReason = (error: AppError): string =>
  "What it paid for refused the money (" +
  (error.messageKey ?? error.code) +
  "): " +
  error.message +
  " Nothing was credited; the payment is as it was.";

/**
 * What follows a confirmation outside its transaction: the kind's
 * `afterConfirmed`, for the confirmation that moved the attempt, and again for
 * a later delivery of it where the first turn failed (review P6).
 *
 * It has three endings and none is silent. It completes. It answers that the
 * record did not take the money, and the attempt is marked
 * {@link NOT_APPLIED_FLAG}. Or it throws, with the status already committed:
 * the attempt is marked {@link FOLLOW_UP_FAILED_FLAG}, the operators are told,
 * and the error goes on so that a gateway delivers again. That delivery takes
 * the mark off and comes back here with `redelivered`; if it throws too, the
 * mark is written again.
 */
async function followUp(
  told: { kind: PayableKind; id: string },
  transaction: PaymentTransaction,
  confirmed: ConfirmedPayment,
  evidence: ConfirmationEvidence | ClosureEvidence,
  redelivered: boolean,
): Promise<{ transaction: PaymentTransaction; unapplied: string | null }> {
  if (!told.kind.afterConfirmed) return { transaction, unapplied: null };
  const context: SettlementContext = {
    transactionId: transaction.id,
    providerKey: transaction.providerKey,
    actor: actorOf(evidence),
    ...(redelivered ? { redelivered } : {}),
  };
  let refusal: PaymentNotApplied | null;
  try {
    refusal = (await told.kind.afterConfirmed(told.id, confirmed, context)) ?? null;
  } catch (error) {
    await markForReview(
      transaction,
      FOLLOW_UP_FAILED_FLAG,
      "The payment is confirmed, and what follows a confirmation failed (" +
        faultName(error) +
        "): what it paid for may not have moved. The same confirmation, delivered or confirmed " +
        "again, tries again.",
      evidence,
    );
    throw error;
  }
  if (!refusal) return { transaction, unapplied: null };
  return {
    transaction: await markForReview(transaction, NOT_APPLIED_FLAG, refusal.reason, evidence),
    unapplied: refusal.reason,
  };
}

/** A failure's name for an operator: a key or a class, never a message that may quote data. */
const faultName = (error: unknown): string =>
  error instanceof AppError
    ? (error.messageKey ?? error.code)
    : error instanceof Error
      ? error.name
      : "an unknown failure";

/**
 * A confirmation that names a charge another attempt was paid by: nothing
 * settles (review P3).
 *
 * One charge is one payment. A messenger's notice carries the charge's id, and
 * where the messenger can be asked it is asked about THAT id, so a holder of
 * the webhook's secret with one real charge could present it for every open
 * attempt of the same amount. The attempt stays where it was (the real charge
 * for it can still arrive), is marked, and the operators are told once.
 */
async function refuseReusedCharge(
  current: PaymentTransaction,
  chargeId: string,
  evidence: { source: string },
): Promise<SettleResult> {
  const holder = await findPaymentTransactionByCharge(current.providerKey, chargeId);
  const reason =
    "The gateway's charge " +
    chargeId +
    " already paid another payment" +
    (holder ? " (" + (holder.trackingCode ?? holder.id) + ")." : ".") +
    " Nothing was settled for this one.";
  const transaction = await markForReview(current, CHARGE_REUSED_FLAG, reason, evidence);
  return { transaction, changed: false, mismatch: false, unapplied: reason };
}

/**
 * Mark an attempt for an operator and tell them, once per attempt and mark
 * however often the gateway repeats itself. Never inside the settlement's
 * transaction: a mark that rolled back with what it reports would say nothing.
 */
async function markForReview(
  transaction: PaymentTransaction,
  flag: string,
  reason: string,
  evidence: { source: string },
): Promise<PaymentTransaction> {
  logger.error(
    {
      transactionId: transaction.id,
      providerKey: transaction.providerKey,
      relatedType: transaction.relatedType,
      flag,
      reason,
      source: evidence.source,
    },
    "a payment arrived and was not applied: marked for an operator",
  );
  if (!(await flagPaymentTransaction(transaction.id, flag))) return transaction;
  const marked = (await findPaymentTransactionById(transaction.id)) ?? transaction;
  await notifyOpsOfReview(marked, { flag, reason, source: evidence.source });
  return marked;
}

/** Whether the payable had expired when its money arrived. */
async function isLate(kind: PayableKind, id: string): Promise<boolean> {
  const payable = await kind.describe(id);
  return payable?.expiresAt ? payable.expiresAt.getTime() < Date.now() : false;
}

/**
 * A confirmation that is not the attempt's: nothing settles (D81.6).
 *
 * The attempt stays where it was, so the right confirmation can still arrive
 * and an operator can still decide it by hand. It is marked, and ops is told
 * once per attempt however often the gateway repeats itself.
 */
async function refuseMismatch(
  current: PaymentTransaction,
  reported: ConfirmationEvidence,
): Promise<SettleResult> {
  logger.error(
    {
      transactionId: current.id,
      providerKey: current.providerKey,
      expected: { amountMinor: current.amountMinor, currencyCode: current.currencyCode },
      reported: { amountMinor: reported.amountMinor, currencyCode: reported.currencyCode },
      source: reported.source,
    },
    "payment confirmation refused: the amount or the currency is not the attempt's",
  );
  // Told when the mark is first written, so a gateway that repeats the same
  // wrong confirmation tells nobody a second time; the notice is deduped by
  // the attempt as well, for two deliveries that arrive together.
  if (await flagPaymentTransaction(current.id, AMOUNT_MISMATCH_FLAG)) {
    await notifyOpsOfMismatch(current, {
      amountMinor: reported.amountMinor,
      currencyCode: reported.currencyCode,
      source: reported.source,
    });
  }
  const transaction = (await findPaymentTransactionById(current.id)) ?? current;
  return { transaction, changed: false, mismatch: true, unapplied: null };
}

/**
 * A payer's dispute, as the gateway reports it (#338): recorded on the payment
 * and told to the operators, once when it opens and once when it is lost. It
 * settles nothing and takes nothing back from what the payment bought. A
 * dispute that ends without a loss takes its mark off.
 *
 * Another mark on the payment stays: some are work the settlement claims by
 * them ({@link FOLLOW_UP_FAILED_FLAG}). The operators are told all the same.
 */
export async function recordDispute(
  transaction: PaymentTransaction,
  dispute: {
    state: "open" | "lost" | "over";
    amountMinor: number | null;
    currencyCode: string | null;
    category: string | null;
    source: string;
  },
): Promise<void> {
  if (dispute.state === "over") {
    await clearPaymentTransactionFlag(transaction.id, DISPUTED_FLAG);
    await clearPaymentTransactionFlag(transaction.id, DISPUTE_LOST_FLAG);
    return;
  }
  const lost = dispute.state === "lost";
  // The notice that it opened, delivered after the one that it was lost.
  if (!lost && transaction.opsFlag === DISPUTE_LOST_FLAG) return;
  const flag = lost ? DISPUTE_LOST_FLAG : DISPUTED_FLAG;
  const amount =
    dispute.amountMinor === null
      ? "an amount the gateway did not name"
      : `${dispute.amountMinor} ${dispute.currencyCode?.toUpperCase() ?? ""} (minor units)`;
  const reason = lost
    ? `The payer's bank decided a dispute of ${amount} for the payer: the money is back with them. What the payment bought was not taken back.`
    : `The payer disputed ${amount} with their bank (${dispute.category ?? "no reason given"}). Answer it at the gateway before its deadline.`;
  if (transaction.opsFlag === null || transaction.opsFlag === DISPUTED_FLAG) {
    await flagPaymentTransaction(transaction.id, flag);
  }
  logger.warn(
    { transactionId: transaction.id, providerKey: transaction.providerKey, flag },
    "a payment was disputed: told to the operators",
  );
  const marked = (await findPaymentTransactionById(transaction.id)) ?? transaction;
  await notifyOpsOfReview(marked, { flag, reason, source: dispute.source });
}

/**
 * A gateway's own verification that named another amount (#338). The attempt is
 * closed, because this gateway will not verify it as asked, and the money may
 * have been taken: it is marked and the operators are told, once, as for a
 * notice that names another amount. A reversal the gateway did not make is told
 * as well, because then the money is at the bank until a person returns it.
 */
export async function reportTakenMismatch(
  transaction: PaymentTransaction,
  reported: { amountMinor: number | null; reversalFailed: boolean; source: string },
): Promise<PaymentTransaction> {
  if (!(await flagPaymentTransaction(transaction.id, AMOUNT_MISMATCH_FLAG))) return transaction;
  const marked = (await findPaymentTransactionById(transaction.id)) ?? transaction;
  await notifyOpsOfMismatch(marked, {
    amountMinor: reported.amountMinor,
    currencyCode: reported.amountMinor === null ? null : transaction.currencyCode,
    source: reported.source,
  });
  if (reported.reversalFailed) {
    await notifyOpsOfReview(marked, {
      flag: AMOUNT_MISMATCH_FLAG,
      reason:
        "The gateway took another amount and did not give it back when asked. Return it by hand.",
      source: reported.source,
    });
  }
  return marked;
}

/**
 * What the payer hears from payments: that the money arrived, unless the kind
 * says so itself, and that an operator refused their receipt, with the reason.
 * A gateway's decline and their own cancellation they saw happen.
 */
async function tellPayer(
  transaction: PaymentTransaction,
  kind: PayableKind | undefined,
  evidence: ConfirmationEvidence | ClosureEvidence,
  confirmed: ConfirmedPayment | null,
  closed: ClosedPayment | null,
): Promise<void> {
  const description = kind?.label ?? "a payment";
  if (confirmed && !kind?.tellsPayerOfConfirmation) {
    await notifyPayerOfConfirmation(transaction, description);
  }
  if (closed?.status === "FAILED" && evidence.operator) {
    await notifyPayerOfRejection(transaction, description, closed.reason ?? "");
  }
}

/**
 * A gateway refused one try at an attempt, and the attempt goes on (review
 * P1).
 *
 * A decline is not an ending where the gateway keeps the payment open under
 * the same reference: a Stripe PaymentIntent returns to
 * `requires_payment_method` and the payer pays it with another card. Writing
 * FAILED there closed the row, and the confirmation that followed found it
 * closed and drove nothing: paid, with an unpaid order. So this writes no
 * status. It tells the kind, which keeps the decline in its record's history,
 * and says so in the log. What ends such an attempt is the gateway's own
 * cancellation, which is a closure and goes to {@link settle}.
 *
 * Returns whether the attempt was open to be told of.
 */
export async function recordDecline(
  transactionId: string,
  decline: { source: string; code?: string | null },
): Promise<boolean> {
  const current = await findPaymentTransactionById(transactionId);
  if (!current) throw new NotFoundError({ messageKey: "payment.transaction_not_found" });
  // A try refused after the money arrived, or on an attempt already closed,
  // is news of nothing.
  if (current.status !== "PENDING" && current.status !== "CLAIMED") return false;
  const code = decline.code?.trim() || undefined;
  logger.info(
    { transactionId: current.id, providerKey: current.providerKey, source: decline.source, code },
    "a gateway declined one try at a payment: the attempt stays open",
  );
  const kind = payableKind(current.relatedType);
  if (kind?.onDeclined && current.relatedId) {
    await kind.onDeclined(
      current.relatedId,
      { ...(code ? { code } : {}) },
      {
        transactionId: current.id,
        providerKey: current.providerKey,
        actor: actorOf({ source: decline.source }),
      },
    );
  }
  return true;
}

/**
 * Settle the payment attempt identified by a gateway's own reference.
 * Idempotent: an unknown or already-settled attempt is a no-op, so a
 * redelivered webhook never double-settles. Returns whether the attempt was
 * found and whether this call was the one that moved it. A confirmation
 * refused for its amount moved nothing, and reads as such here; a caller that
 * must tell it apart finds the attempt and calls {@link settle}.
 *
 * 🔒 `providerKey` is whose word this is (review P5), and the attempt must be
 * that provider's: a reference is unique across the ledger, so without it a
 * caller that proved itself as one gateway settles another gateway's attempt
 * by naming its reference. An attempt of another provider is answered as one
 * that does not exist, settles nothing, and is said in the log.
 */
export function settlePaymentByProviderRef(
  providerRef: string,
  status: "CONFIRMED",
  evidence: ConfirmationEvidence,
  providerKey: string,
): Promise<{ found: boolean; changed: boolean }>;
export function settlePaymentByProviderRef(
  providerRef: string,
  status: "FAILED" | "CANCELLED",
  evidence: ClosureEvidence,
  providerKey: string,
): Promise<{ found: boolean; changed: boolean }>;
export async function settlePaymentByProviderRef(
  providerRef: string,
  status: "CONFIRMED" | "FAILED" | "CANCELLED",
  evidence: ConfirmationEvidence | ClosureEvidence,
  providerKey: string,
): Promise<{ found: boolean; changed: boolean }> {
  const existing = await findPaymentTransactionByProviderRef(providerRef);
  if (!existing) return { found: false, changed: false };
  if (existing.providerKey !== providerKey) {
    logger.warn(
      {
        transactionId: existing.id,
        attemptProviderKey: existing.providerKey,
        claimedProviderKey: providerKey,
        status,
        source: evidence.source,
      },
      "a gateway named a payment attempt that is another provider's: nothing was settled",
    );
    return { found: false, changed: false };
  }
  const { changed } =
    status === "CONFIRMED"
      ? await settle(existing.id, status, evidence as ConfirmationEvidence)
      : await settle(existing.id, status, evidence as ClosureEvidence);
  return { found: true, changed };
}

// --- admin: confirm / reject an offline receipt -----------------------------

/** Whether a payment is this reach's: the row says whose it is (#222). */
const isTheirs = (payment: PaymentTransaction, reach: OrgReach): boolean =>
  speaksForTheInstance(reach) || payment.organizationId === reach.organizationId;

/**
 * The transaction, if the operator's organisation reaches what it settles
 * (#1110) — the same 404 an unknown id gives otherwise.
 *
 * The row carries the organisation of the record it pays for, null for the
 * instance's. A kind with a desk of its own is asked of the record as well
 * (`PayableKind.review.inReach`): an order's is, and nothing asked
 * until #1110, so an operator in one organisation confirmed a receipt against
 * another's order. A record of a kind with no desk of its own is reached by its
 * own organisation's operators, and one with no organisation, a wallet's top-up,
 * by whoever speaks for the instance (#222): confirming one credits money that
 * is spent everywhere, to an account the operator may hold.
 */
async function transactionInReach(id: string, reachFor: (permission: string) => OrgReach) {
  const current = await findPaymentTransactionById(id);
  if (!current) throw new NotFoundError({ messageKey: "payment.transaction_not_found" });
  const review = payableKind(current.relatedType)?.review;
  const reach = reachFor(review?.permission ?? PAYMENTS_PROCESS);
  // A receipt naming no record is refused rather than waved through: there is
  // nothing to check its organisation against.
  const inReach =
    isTheirs(current, reach) && (!review || (await review.inReach(current.relatedId, reach)));
  if (!inReach) throw new NotFoundError({ messageKey: "payment.transaction_not_found" });
  return current;
}

/**
 * What the desk's confirm or refusal came to: the attempt as it is now, and
 * whether THIS call is the one that settled it (F-531). Only that call is
 * audited: a repeat, or a call that lost the race to another settlement, did
 * nothing and writes no second "confirmed".
 */
export interface DeskSettlement {
  transaction: PaymentTransaction;
  changed: boolean;
}

async function confirmInReach(
  id: string,
  operator: OfflineDeskOperator,
  reachFor: (permission: string) => OrgReach,
): Promise<DeskSettlement> {
  const current = await transactionInReach(id, reachFor);
  // A CONFIRMED attempt is confirmed again without error, and goes through
  // the settlement all the same (review P6): it writes nothing there, and
  // where what followed the confirmation had failed it gives it another
  // turn. An operator pressing confirm again is how an order whose drive to
  // paid threw is finished without waiting for the gateway.
  if (current.status === "FAILED" || current.status === "CANCELLED") {
    throw new ConflictError({ messageKey: "payment.not_confirmable" });
  }
  // The desk confirms money that ARRIVED (#9: F-169). An outgoing attempt is a
  // refund on its way back and is settled by that refund's own answer; through
  // here an operator's word recorded money leaving that nobody had sent.
  if (current.direction === "OUT") {
    throw new ConflictError({ messageKey: "payment.outgoing_not_confirmable" });
  }

  // 🔒 A person's word is not a gateway's (#338, F-169). An open attempt at a
  // gateway or a relay is confirmed by whoever holds the money; the desk
  // confirms a receipt, or a transfer whose payer sent none. The exception is
  // one that party HAS spoken of: a confirmation refused for its amount or by
  // the record itself is left open and marked for exactly this decision.
  if (
    (current.status === "PENDING" || current.status === "CLAIMED") &&
    !(await awaitsReceipt(current)) &&
    current.opsFlag !== AMOUNT_MISMATCH_FLAG &&
    current.opsFlag !== APPLY_REFUSED_FLAG
  ) {
    throw new ConflictError({ messageKey: "payment.gateway_not_confirmed" });
  }

  // 🔒 BEFORE the settle, not after it (#987). The refusal has to land while
  // nothing has been written: settling the attempt and then refusing the move
  // would leave a CONFIRMED receipt against an unpaid order that no retry by
  // this operator could move: the same refusal would meet it every time.
  const source = "offline-confirm";
  await payableKind(current.relatedType)?.review?.assertMayConfirm?.(
    current.relatedId,
    actorOf({ source, operator }),
  );

  // An operator's approval of a receipt is evidence of the attempt's own
  // amount (D81.6): what they compared the receipt with is this row.
  const { transaction, changed } = await settle(id, "CONFIRMED", {
    by: { kind: "operator", userId: operator.adminUserId },
    amountMinor: current.amountMinor,
    currencyCode: current.currencyCode,
    source,
    operator,
  });
  return { transaction, changed };
}

async function rejectInReach(
  id: string,
  operator: OfflineDeskOperator,
  reachFor: (permission: string) => OrgReach,
  reason?: string | null,
): Promise<DeskSettlement> {
  const current = await transactionInReach(id, reachFor);
  if (current.status === "FAILED") {
    // Closed by the re-check with no answer: an operator who looked it up at the
    // gateway and found no money, or gave it back there, says so here and the
    // attempt leaves the queue. Any other closed one is refused already.
    if (await clearPaymentTransactionFlag(id, RECHECK_UNRESOLVED_FLAG)) {
      return { transaction: { ...current, opsFlag: null }, changed: true };
    }
    return { transaction: current, changed: false }; // idempotent
  }
  if (current.status !== "PENDING" && current.status !== "CLAIMED") {
    throw new ConflictError({ messageKey: "payment.not_rejectable" });
  }
  // The reason is the row's `reason`, where the payer's own view and the desk read
  // it (M81 T81.8). It is never written over `bankRef`, which is what the payer
  // typed on their receipt (F-165).
  const { transaction, changed } = await settle(id, "FAILED", {
    source: "offline-reject",
    reason: reason?.trim() || null,
    operator,
  });
  return { transaction, changed };
}

/**
 * An admin confirms an offline receipt: the attempt settles CONFIRMED and what
 * it paid for is told (an order moves to paid, a top-up is credited).
 * Idempotent — confirming twice settles once. A terminal (FAILED/CANCELLED)
 * attempt cannot be confirmed.
 *
 * The caller has established that this operator may review the payment, and
 * with which reach: the desk's routes do, through {@link confirmAtTheDesk}.
 */
export function confirmOfflinePayment(
  id: string,
  operator: OfflineDeskOperator,
  access: OrgReach,
): Promise<PaymentTransaction> {
  return confirmInReach(id, operator, () => access).then((r) => r.transaction);
}

/**
 * An admin rejects an offline receipt: the attempt settles FAILED and what it
 * was for is told (an order still awaiting money goes back to payable). It
 * never touches a record that has already been paid.
 */
export function rejectOfflinePayment(
  id: string,
  operator: OfflineDeskOperator,
  access: OrgReach,
  reason?: string | null,
): Promise<PaymentTransaction> {
  return rejectInReach(id, operator, () => access, reason).then((r) => r.transaction);
}

// --- the desk: who may review which payment ---------------------------------

/** An operator as the desk's routes know one: what they hold, and how far each permission reaches. */
export interface DeskReviewer extends OfflineDeskOperator {
  /** The permissions the operator's roles expand to, each with its scope. */
  grants: Iterable<string>;
  reachFor(permission: string): OrgReach;
}

/** The longest reason a refusal carries: the payer is shown it. */
export const REJECT_REASON_MAX = 300;

/**
 * Whether this operator may confirm or refuse a payment of this kind
 * (M81 T81.8). A kind with a desk of its own names the permission (an order's
 * is `orders.create`, as it was); every other payment, and one whose kind
 * nobody declares, takes `payments:review`.
 */
export function mayReview(
  reviewer: Pick<DeskReviewer, "capabilities" | "grants">,
  relatedType: string | null,
): boolean {
  const permission = payableKind(relatedType)?.review?.permission;
  return permission
    ? permissionGranted(reviewer.grants, permission)
    : permissionGranted(reviewer.grants, PAYMENTS_PROCESS);
}

/**
 * The transaction, for an operator who may review its kind: 404 where it does
 * not exist, 403 where it does and its kind is another desk's. The 403 names
 * nothing an operator of the other desk could not already list.
 */
async function reviewable(id: string, reviewer: DeskReviewer): Promise<PaymentTransaction> {
  const current = await findPaymentTransactionById(id);
  if (!current) throw new NotFoundError({ messageKey: "payment.transaction_not_found" });
  if (!mayReview(reviewer, current.relatedType)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  return current;
}

/**
 * An attempt the re-check closed with no answer, for an operator who may act
 * on it; null for any other, which is confirmed or refused as it was.
 */
export async function unresolvedAtTheDesk(
  id: string,
  reviewer: DeskReviewer,
): Promise<PaymentTransaction | null> {
  await reviewable(id, reviewer);
  const current = await transactionInReach(id, (permission) => reviewer.reachFor(permission));
  return current.status === "FAILED" && current.opsFlag === RECHECK_UNRESOLVED_FLAG
    ? current
    : null;
}

/** The desk confirms a receipt: the permission its kind asks for, then {@link confirmOfflinePayment}. */
export async function confirmAtTheDesk(
  id: string,
  reviewer: DeskReviewer,
): Promise<DeskSettlement> {
  await reviewable(id, reviewer);
  return confirmInReach(id, reviewer, (permission) => reviewer.reachFor(permission));
}

/**
 * The desk refuses one. A kind without a desk of its own must be given the
 * reason, of 1 to 300 characters, because payments tell the payer and that is
 * what they are told. An order's refusal keeps the contract it had: a reason
 * is optional there.
 */
export async function rejectAtTheDesk(
  id: string,
  reviewer: DeskReviewer,
  reason?: string | null,
): Promise<DeskSettlement> {
  const current = await reviewable(id, reviewer);
  const given = reason?.trim() ?? "";
  if (!payableKind(current.relatedType)?.review && (!given || given.length > REJECT_REASON_MAX)) {
    throw new ValidationError(
      { reason: "payments.reject_reason_required" },
      { messageKey: "payments.reject_reason_required" },
    );
  }
  return rejectInReach(id, reviewer, (permission) => reviewer.reachFor(permission), reason);
}

/** The asset an operator reads a receipt from, for one who may review the payment. */
export async function receiptAtTheDesk(
  id: string,
  reviewer: DeskReviewer,
): Promise<{ transaction: PaymentTransaction; receiptAssetId: string }> {
  await reviewable(id, reviewer);
  const transaction = await transactionInReach(id, (permission) => reviewer.reachFor(permission));
  if (!transaction.receiptAssetId) {
    throw new NotFoundError({ messageKey: "payments.receipt_not_found" });
  }
  return { transaction, receiptAssetId: transaction.receiptAssetId };
}

/**
 * Whether this operator works ANY part of the queue: `payments:review`, or
 * the permission of a kind that has a desk of its own. `read` asks for the
 * permission that lists the queue, `act` for the one that settles.
 */
export function worksTheQueue(
  reviewer: Pick<DeskReviewer, "capabilities" | "grants">,
  what: "read" | "act",
): boolean {
  if (permissionGranted(reviewer.grants, what === "read" ? PAYMENTS_LIST : PAYMENTS_PROCESS)) {
    return true;
  }
  return payableKinds().some((kind) => {
    if (!kind.review) return false;
    const permission =
      what === "read"
        ? (kind.review.listPermission ?? kind.review.permission)
        : kind.review.permission;
    return permissionGranted(reviewer.grants, permission);
  });
}

/**
 * The kinds whose payments this operator is not shown: those with a desk of
 * their own whose queue the operator cannot read. An operator who holds only
 * `payments:review` works the queue of everything else and does not read the
 * shop's orders through it.
 */
export function kindsHiddenFrom(reviewer: Pick<DeskReviewer, "grants">): string[] {
  return payableKinds()
    .filter(
      (kind) =>
        kind.review &&
        !permissionGranted(reviewer.grants, kind.review.listPermission ?? kind.review.permission),
    )
    .map((kind) => kind.key);
}

/** Whose payments an operator is shown (#222): {@link PaymentRowsReach}. */
export function rowsInReach(reviewer: Pick<DeskReviewer, "reachFor">): PaymentRowsReach {
  const desks = payableKinds().flatMap(({ key, review }) =>
    review ? [{ key, reach: reviewer.reachFor(review.listPermission ?? review.permission) }] : [],
  );
  const rest = reviewer.reachFor(PAYMENTS_LIST);
  return {
    organizationId: rest.organizationId,
    kindsEverywhere: desks.flatMap(({ key, reach }) => (speaksForTheInstance(reach) ? [key] : [])),
    kindsWithADesk: desks.map(({ key }) => key),
    restEverywhere: speaksForTheInstance(rest),
  };
}
