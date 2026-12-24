import { failWalletDeposit, type TopUpPaymentRequest } from "../../modules/wallet/public/index.js";
import { WALLET_DEPOSIT_KIND } from "../../modules/payments/public/payables.js";
import { findLatestPaymentTransactionFor } from "../../repositories/payments/payment-transaction.repository.js";
import { startPayment, type PaymentSession } from "./payment-start.service.js";

/**
 * Paying into a wallet (M29 T29.17d), the half that takes the money.
 *
 * A top-up rides the SAME payment-provider seam a checkout does: the wallet
 * opens a PENDING deposit, and a payment for it is started the way a payment
 * for any record is (M81 T81.8): one attempt for what the deposit owes, in
 * the registry of payable kinds as `wallet_deposit`. Only a confirmation
 * credits the wallet, once, whoever confirms it (`payment-settlement`). No
 * money is created here.
 *
 * It is the payments module's because the payment providers are (M80 T80.2,
 * M81 T81.7): the wallet module knows a deposit and a credit, and nothing of
 * how one is paid for.
 * The route is the wallet's (M80 T80.5); it reaches this through
 * `wallet.topUp.payment`, which `wallet-top-up.decorator.ts` answers.
 */

/**
 * Start the payment for a deposit the wallet opened: a free amount, or a
 * top-up product sold by payment (M81 T81.9). Through the method the buyer
 * chose, or the default provider where the request names none.
 *
 * What is owed is not taken from the request. The `wallet_deposit` kind reads
 * it from the deposit, which for a product recorded the price it was opened
 * at, and that is the amount every confirmation is compared with (D81.6).
 */
export async function startDepositPayment(request: TopUpPaymentRequest): Promise<PaymentSession> {
  try {
    return await startPayment({
      payable: { kind: WALLET_DEPOSIT_KIND, id: request.depositId },
      methodKey: request.methodKey,
      actor: { userId: request.userId },
      returnUrl: request.returnUrl ?? null,
      idempotencyKey: `deposit-pay:${request.depositId}`,
      gateway: { idempotencyKey: `deposit:${request.depositId}` },
    });
  } catch (error) {
    // A method that is not enabled, or cannot take the currency, is refused
    // before an attempt is written. The deposit was opened for this payment
    // alone, so it is closed and not left waiting for money nobody was asked
    // for. Where an attempt WAS written (the gateway failed after it), the
    // deposit stays open: whatever confirms that attempt has to find it.
    const attempt = await findLatestPaymentTransactionFor(WALLET_DEPOSIT_KIND, request.depositId);
    if (!attempt) await failWalletDeposit(request.depositId, "CANCELLED");
    throw error;
  }
}
