import type { PaymentTransaction } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import {
  getPaymentProvider,
  listPaymentTransactionsFor,
  settlePaymentByProviderRef,
  type ClosureEvidence,
} from "../../modules/payments/public/index.js";
import { isGatewayPayment } from "./money-by-hand.js";

/** Every attempt to take money for an order, the newest first. */
export async function paymentAttemptsOf(orderId: string): Promise<PaymentTransaction[]> {
  const rows = await listPaymentTransactionsFor("order", orderId);
  return rows.filter((row) => row.direction === "IN");
}

/** The ones a payer may still finish at a gateway. */
export const openAtAGateway = (attempts: readonly PaymentTransaction[]): PaymentTransaction[] =>
  attempts.filter((attempt) => attempt.status === "PENDING" && isGatewayPayment(attempt));

/**
 * Takes an open attempt back at its gateway, then closes it on the ledger. The
 * gateway FIRST: closed only here, the page the payer still holds could be paid.
 * One that refuses (the payment is being taken) throws, and nothing is closed.
 * False where the gateway has no such thing: the attempt is left as it is.
 */
export async function withdrawAttempt(
  attempt: PaymentTransaction,
  evidence: ClosureEvidence,
): Promise<boolean> {
  const provider = getPaymentProvider(attempt.providerKey);
  if (!attempt.providerRef || !provider?.cancel) return false;
  await provider.cancel(attempt.providerRef);
  await settlePaymentByProviderRef(attempt.providerRef, "CANCELLED", evidence, provider.key);
  return true;
}

/**
 * An order that is being called off stops asking for its balance. A gateway that
 * cannot take the payment back does not hold the cancellation up: money that
 * arrives after it is marked as not applied, and the operators are told.
 */
export async function withdrawOpenAttempts(orderId: string): Promise<void> {
  for (const attempt of openAtAGateway(await paymentAttemptsOf(orderId))) {
    try {
      await withdrawAttempt(attempt, {
        source: "order-called-off",
        reason: "The order was cancelled or refunded before this was paid.",
      });
    } catch (error) {
      logger.warn(
        {
          orderId,
          transactionId: attempt.id,
          error: error instanceof Error ? error.message : String(error),
        },
        "an open payment of an order being called off could not be withdrawn at its gateway",
      );
    }
  }
}
