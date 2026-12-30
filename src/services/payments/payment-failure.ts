import type { PaymentTransaction } from "../../generated/prisma/client.js";
import { resolveMessage } from "../../i18n/message-catalog.js";

/** What the scheduled re-check writes as the `reason` of an attempt it closes: a catalogue key. */
export const RECHECK_REASON = {
  windowEnded: "payment.recheck.window_ended",
  unresolved: "payment.recheck.unresolved",
} as const;

/** The mark of an attempt the re-check closed with no answer from its gateway. */
export const RECHECK_UNRESOLVED_FLAG = "payments.recheck_unresolved";

/**
 * Why an attempt ended without paying, as its payer is told: one of a closed
 * list, each with a sentence in the catalogue (`payment.failure.<key>`).
 *
 * - `declined`: the gateway, asked, said it was not paid.
 * - `abandoned`: the payer cancelled it, or left the bank's page.
 * - `expired`: nobody finished it in time, and the gateway says it was not paid.
 * - `no_answer`: the gateway could not be reached; a person at the shop checks it
 *   (and once they have found no money there, it is `expired`).
 * - `under_review`: money may have moved and paid nothing (another amount, a
 *   record that could not take it); a person at the shop checks it. Never
 *   "declined": the payer must not be sent to pay again as if nothing left
 *   their account.
 * - `refused_by_shop`: an operator refused the receipt.
 * - `not_started`: the gateway refused to open the payment; nothing was asked
 *   of the payer.
 * - `withdrawn`: the shop closed it, for the amount changed or the order was
 *   called off.
 */
export const PAYMENT_FAILURE_REASONS = [
  "declined",
  "abandoned",
  "expired",
  "no_answer",
  "under_review",
  "refused_by_shop",
  "not_started",
  "withdrawn",
] as const;
export type PaymentFailureReason = (typeof PAYMENT_FAILURE_REASONS)[number];

export interface PaymentFailure {
  reasonKey: PaymentFailureReason;
  /** What the operator who refused the receipt wrote to the payer; null for any other reason. */
  rejectionReason: string | null;
}

/** The message key of a reason's sentence. */
export const paymentFailureMessageKey = (key: PaymentFailureReason) => `payment.failure.${key}`;

/** A failure as an answer carries it: with its reason's sentence, in the reader's language. */
export interface ToldPaymentFailure extends PaymentFailure {
  reason: string;
}

export const tellPaymentFailure = (
  failure: PaymentFailure | null,
  locale: string,
): ToldPaymentFailure | null =>
  failure && {
    ...failure,
    reason: resolveMessage(paymentFailureMessageKey(failure.reasonKey), locale),
  };

/**
 * Read from what the ledger row records, so an attempt closed before this
 * existed has its reason too. Null for one that is open or paid.
 *
 * 🔒 The row's `reason` leaves here only as an operator's words on a refused
 * payment. On a cancelled row it is the system's own note, in English, and a
 * gateway's code or text is never on the row at all: it goes to the log.
 */
export function paymentFailureOf(
  attempt: Pick<PaymentTransaction, "status" | "reason" | "opsFlag" | "providerRef">,
  offline: boolean,
): PaymentFailure | null {
  if (attempt.status !== "FAILED" && attempt.status !== "CANCELLED") return null;
  const because = (reasonKey: PaymentFailureReason, rejectionReason: string | null = null) => ({
    reasonKey,
    rejectionReason,
  });
  if (attempt.opsFlag && attempt.opsFlag !== RECHECK_UNRESOLVED_FLAG) {
    return because("under_review");
  }
  if (attempt.status === "CANCELLED") return because(attempt.reason ? "withdrawn" : "abandoned");
  if (attempt.reason === RECHECK_REASON.windowEnded) return because("expired");
  if (attempt.reason === RECHECK_REASON.unresolved) {
    // The mark comes off when the desk, having looked, found no money.
    return because(attempt.opsFlag ? "no_answer" : "expired");
  }
  if (offline || attempt.reason) return because("refused_by_shop", attempt.reason);
  return because(attempt.providerRef ? "declined" : "not_started");
}
