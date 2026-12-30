import type { PaymentTransaction } from "../../generated/prisma/client.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { INSTANCE_READER, resolveAdminActors } from "../actor/actor.js";
import { formatAmountForMessage, formatPlainAmount } from "../currency/format-amount.js";
import { notify } from "../notifications/notify.js";

/**
 * What the payments module tells people about one attempt (M81 T81.8). Each
 * is deduped by the transaction, so a repeated confirmation, a second receipt
 * or a gateway that says the same wrong thing five times tells nobody twice.
 * `notify` never throws into its caller: a slow channel cannot touch the
 * money path.
 */

const kindOf = (transaction: PaymentTransaction) => transaction.relatedType ?? "payment";

/** The payer's address, where the attempt has a payer with one. */
async function payerAddress(transaction: PaymentTransaction): Promise<string | null> {
  if (!transaction.userId) return null;
  return (await findUserById(transaction.userId))?.email ?? null;
}

/** The money arrived: said to the payer, unless the kind says it itself. */
export async function notifyPayerOfConfirmation(
  transaction: PaymentTransaction,
  description: string,
): Promise<void> {
  const address = await payerAddress(transaction);
  if (!address) return;
  await notify(
    "payments.confirmed",
    {
      formattedAmount: await formatAmountForMessage(
        transaction.amountMinor,
        transaction.currencyCode,
      ),
      amount: await formatPlainAmount(transaction.amountMinor, transaction.currencyCode),
      currency: transaction.currencyCode,
      trackingCode: transaction.trackingCode ?? "",
      kind: kindOf(transaction),
      description,
    },
    {
      user: address,
      dedupeKey: `payment-confirmed:${transaction.id}`,
      origin: { type: "payment_transaction", id: transaction.id },
    },
  );
}

/** An operator refused the receipt: said to the payer, with the operator's reason. */
export async function notifyPayerOfRejection(
  transaction: PaymentTransaction,
  description: string,
  reason: string,
): Promise<void> {
  const address = await payerAddress(transaction);
  if (!address) return;
  await notify(
    "payments.rejected",
    {
      formattedAmount: await formatAmountForMessage(
        transaction.amountMinor,
        transaction.currencyCode,
      ),
      amount: await formatPlainAmount(transaction.amountMinor, transaction.currencyCode),
      currency: transaction.currencyCode,
      trackingCode: transaction.trackingCode ?? "",
      kind: kindOf(transaction),
      description,
      reason,
    },
    {
      user: address,
      dedupeKey: `payment-rejected:${transaction.id}`,
      origin: { type: "payment_transaction", id: transaction.id },
    },
  );
}

/** A receipt is waiting at the desk. */
export async function notifyOpsOfReceipt(transaction: PaymentTransaction): Promise<void> {
  // The name the panel shows for the account, never its address.
  const payer = transaction.userId
    ? (await resolveAdminActors([transaction.userId], INSTANCE_READER)).get(transaction.userId)
    : undefined;
  await notify(
    "payments.receipt_submitted",
    {
      transactionId: transaction.id,
      trackingCode: transaction.trackingCode ?? "",
      kind: kindOf(transaction),
      formattedAmount: await formatAmountForMessage(
        transaction.amountMinor,
        transaction.currencyCode,
      ),
      amount: await formatPlainAmount(transaction.amountMinor, transaction.currencyCode),
      currency: transaction.currencyCode,
      payer: payer?.displayName ?? "",
    },
    {
      dedupeKey: `payment-receipt:${transaction.id}`,
      origin: { type: "payment_transaction", id: transaction.id },
    },
  );
}

/** A confirmation named an amount or a currency that is not the attempt's. */
export async function notifyOpsOfMismatch(
  transaction: PaymentTransaction,
  reported: { amountMinor: number | null; currencyCode: string | null; source: string },
): Promise<void> {
  await notify(
    "payments.amount_mismatch",
    {
      transactionId: transaction.id,
      trackingCode: transaction.trackingCode ?? transaction.id,
      providerKey: transaction.providerKey,
      kind: kindOf(transaction),
      expectedAmountMinor: String(transaction.amountMinor),
      expectedCurrency: transaction.currencyCode,
      reportedAmountMinor: reported.amountMinor === null ? "none" : String(reported.amountMinor),
      reportedCurrency: reported.currencyCode ?? "none",
      source: reported.source,
    },
    {
      dedupeKey: `payment-amount-mismatch:${transaction.id}`,
      origin: { type: "payment_transaction", id: transaction.id },
    },
  );
}

/**
 * Money arrived and nothing took it (review P2 to P4): once per attempt and
 * per mark, so a gateway that repeats itself tells nobody twice, and a second
 * thing wrong with the same attempt is still said.
 */
export async function notifyOpsOfReview(
  transaction: PaymentTransaction,
  review: { flag: string; reason: string; source: string },
): Promise<void> {
  await notify(
    "payments.needs_review",
    {
      transactionId: transaction.id,
      trackingCode: transaction.trackingCode ?? transaction.id,
      providerKey: transaction.providerKey,
      kind: kindOf(transaction),
      amountMinor: String(transaction.amountMinor),
      currency: transaction.currencyCode,
      status: transaction.status,
      flag: review.flag,
      reason: review.reason,
      source: review.source,
    },
    {
      dedupeKey: `payment-needs-review:${transaction.id}:${review.flag}`,
      origin: { type: "payment_transaction", id: transaction.id },
    },
  );
}
