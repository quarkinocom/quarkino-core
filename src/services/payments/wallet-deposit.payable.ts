import {
  closeDepositUnlessBeingPaid,
  creditConfirmedDepositInTx,
  findOpenDeposit,
  attachDepositIntent,
  notifyDepositCredited,
} from "../../modules/wallet/public/index.js";
import { definePayableKind, WALLET_DEPOSIT_KIND } from "../../modules/payments/public/payables.js";
import { hasOpenPaymentTransactionFor } from "../../repositories/payments/payment-transaction.repository.js";

/**
 * A wallet top-up as something that can be paid for (M81 T81.8): the payments
 * module's own payable kind, and the registry's default.
 *
 * The wallet opens a PENDING deposit and credits it; this says what a payment
 * for one owes, whose it is, and credits it in the transaction that confirms
 * the payment. Until 2.0.0 that was a branch of the settlement, and a branch
 * only the gateway's callback took: an operator who confirmed a receipt for a
 * top-up settled the attempt and credited nothing.
 */

export const walletDepositKind = definePayableKind({
  key: WALLET_DEPOSIT_KIND,
  label: "Wallet top-up",

  async describe(depositId) {
    const open = await findOpenDeposit(depositId);
    if (!open) return null;
    // 🔒 A deposit opened to be bought at a store is confirmed by the store's
    // receipt and by nothing else: a product that is not sold by payment is
    // not paid for here by naming its deposit (M81 T81.9).
    if (open.deposit.receiptProviderKey !== null) return null;
    return {
      // A product's deposit owes its PRICE, in the price's currency, as it was
      // recorded when the deposit was opened; a free amount owes what it
      // credits. What is credited on confirmation is the deposit's own
      // `amountMinor` either way (D81.7).
      amountMinor: open.deposit.priceMinor ?? open.deposit.amountMinor,
      currencyCode: open.deposit.priceCurrencyCode ?? open.deposit.currencyCode,
      userId: open.ownerUserId,
      // The wallet is instance-wide by the owner's decision of 2026-08-24.
      organizationId: null,
      description: "Wallet top-up",
      metadata: { depositId: open.deposit.id },
    };
  },

  // A wallet is spent in every organisation, so what is added to it is the instance's.
  organizationOf: () => Promise.resolve(null),

  // A wallet has one owner, and only they add to it this way.
  async mayPay(depositId, actor) {
    const open = await findOpenDeposit(depositId);
    return open !== null && actor.userId !== null && open.ownerUserId === actor.userId;
  },

  // And what it is being paid through (M81 T81.10): the deposit keeps the
  // method of its latest attempt, which is what staff filter the deposits by.
  async onStarted(depositId, attempt) {
    await attachDepositIntent(depositId, attempt.providerRef, attempt.methodKey);
  },

  // A late transfer is credited like any other: the money is here, and a
  // wallet is where money a person sent is kept. So is a payment of a deposit
  // that was closed before the money came (review P2). One deposit is one
  // credit: a second payment of it is answered as not applied, which marks
  // the attempt and tells the operators, and is never dropped.
  async onConfirmed(tx, depositId) {
    const credit = await creditConfirmedDepositInTx(tx, depositId);
    if (!credit.credited) return { applied: false, reason: credit.reason };
  },

  // The deposit is closed with its LAST open payment, not its first (review
  // P2): one deposit can have two attempts open, and the one that ends must
  // not fail a deposit the other may still pay. The attempt that is ending is
  // already written closed in this transaction, so it does not count itself.
  async onClosed(tx, depositId, outcome) {
    await closeDepositUnlessBeingPaid(tx, depositId, outcome.status, () =>
      hasOpenPaymentTransactionFor(WALLET_DEPOSIT_KIND, depositId, tx),
    );
  },

  // Deduped by the ledger entry, so it is sent for a committed credit, once.
  async afterConfirmed(depositId) {
    await notifyDepositCredited(depositId);
  },

  // `wallet.credited` says it, with the new balance.
  tellsPayerOfConfirmation: true,
});
