import { reportDepositGatewayRefund } from "../../modules/wallet/public/index.js";
import {
  PAYMENTS_UNRECORDED_GATEWAY_EVENT,
  type UnrecordedGatewayEvent,
} from "../../modules/payments/public/points.js";
import { WALLET_DEPOSIT_KIND } from "../../modules/payments/public/payables.js";
import { findPaymentTransactionByProviderRef } from "../../repositories/payments/payment-transaction.repository.js";
import { defineDecorator } from "../decoration/define.js";
import { logger } from "../../lib/logger.js";

/**
 * A refund the card gateway made of a wallet top-up (F-163).
 *
 * The notice names the payment, and a top-up's payment is an attempt in this
 * module's ledger whose payable is the deposit. The credit goes back out of the
 * wallet the way a store's refund takes it back, and for the part the gateway
 * says it refunded; what the wallet no longer holds freezes it and tells an
 * operator. An event about anything else is left to whoever is asked next (the
 * shop answers for its orders).
 */
export async function takeDepositRefund(event: UnrecordedGatewayEvent): Promise<boolean> {
  if (event.kind !== "refunded" || !event.providerRef) return false;
  const attempt = await findPaymentTransactionByProviderRef(event.providerRef);
  if (attempt?.relatedType !== WALLET_DEPOSIT_KIND || !attempt.relatedId) return false;

  // Money the gateway said it gave back, in the currency it took it in. A notice
  // that names no amount cannot be told from a part, and is not acted on: an
  // operator reads the log and the gateway's own record.
  if (event.amountMinor === null) {
    logger.error(
      { depositId: attempt.relatedId, providerRef: event.providerRef },
      "a gateway refunded a wallet top-up and named no amount; the credit is left as it was",
    );
    return true;
  }
  const outcome = await reportDepositGatewayRefund({
    depositId: attempt.relatedId,
    providerKey: event.providerKey,
    providerRef: event.providerRef,
    refundedMinor: event.amountMinor,
    paidMinor: attempt.amountMinor,
  });
  logger.info(
    { depositId: attempt.relatedId, providerRef: event.providerRef, outcome },
    "a gateway refund of a wallet top-up was taken",
  );
  return true;
}

export const depositsTakeGatewayRefunds = defineDecorator(PAYMENTS_UNRECORDED_GATEWAY_EVENT, {
  key: "payments.deposit-takes-gateway-refund",
  order: 50,
  decorate: (inner) => async (event) => (await takeDepositRefund(event)) || inner(event),
});
