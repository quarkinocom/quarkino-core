import { failWalletDeposit, type TopUpPaymentRequest } from "../../modules/wallet/public/index.js";
import { WALLET_DEPOSIT_KIND } from "../../modules/payments/public/payables.js";
import { findLatestPaymentTransactionFor } from "../../repositories/payments/payment-transaction.repository.js";
import { AppError, ValidationError } from "../../utils/app-error.js";
import { listPayableMethods } from "./my-payments.service.js";
import { resolveDefaultPaymentProviderKey } from "./payment-provider.service.js";
import { settle } from "./payment-settlement.service.js";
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
export async function startDepositPayment(
  request: TopUpPaymentRequest,
): Promise<PaymentSession | null> {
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
    if (!attempt) {
      await failWalletDeposit(request.depositId, "CANCELLED");
      throw error;
    }
    if (!notSetUp(error)) throw error;
    // The gateway holds no payment, and will never confirm one: the attempt is
    // closed, and the deposit with it.
    await settle(attempt.id, "FAILED", { source: "gateway-not-set-up" });
    return refusedForWantOfAMethod(request);
  }
}

/** A start the instance's own setup refused: no credentials for the gateway, or ones it does not know. */
const NOT_SET_UP = new Set([
  "payment_gateway.not_configured",
  "payment_gateway.gateway_unavailable",
]);
// A gateway that did not answer has the second key too, as a 502: it may hold a
// payment, so that attempt stays open for whatever confirms it.
const notSetUp = (error: unknown): boolean =>
  error instanceof AppError && error.statusCode === 400 && NOT_SET_UP.has(error.messageKey ?? "");

/**
 * What the buyer is told, in terms of what their client can do next. "Try again
 * shortly" is what the gateway's refusal says, and here it is never true.
 *
 * A method they chose is not available: choose another. Where they chose none,
 * the instance's default gateway was asked: if another method can take the
 * money they are to choose it, and if none can, nobody here takes a payment,
 * which is the wallet's own refusal (null).
 */
async function refusedForWantOfAMethod(request: TopUpPaymentRequest): Promise<null> {
  if (request.methodKey !== null) {
    throw new ValidationError(
      { methodKey: "payments.method_unavailable" },
      { messageKey: "payments.method_unavailable" },
    );
  }
  const asked = await resolveDefaultPaymentProviderKey();
  const others = await listPayableMethods({
    currencyCode: request.priceCurrencyCode,
    payableKind: WALLET_DEPOSIT_KIND,
  });
  if (others.some((method) => method.providerKey !== asked)) {
    throw new ValidationError(
      { methodKey: "payments.method_required" },
      { messageKey: "payments.method_required" },
    );
  }
  return null;
}
