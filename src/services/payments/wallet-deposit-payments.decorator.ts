import {
  WALLET_DEPOSIT_PAYMENTS,
  type DepositPaymentView,
} from "../../modules/wallet/public/index.js";
import { WALLET_DEPOSIT_KIND } from "../../modules/payments/public/payables.js";
import { findPaymentMethodsByKeys } from "../../repositories/payments/payment-method.repository.js";
import { findLatestPaymentTransactionsFor } from "../../repositories/payments/payment-transaction.repository.js";
import { defineDecorator } from "../decoration/define.js";
import { methodLabel } from "./payment-start.service.js";
import { getPaymentProvider } from "./providers/registry.js";

/**
 * How a wallet's deposits were paid for, answered where the wallet asks
 * (M81 T81.10).
 *
 * The wallet shows a purchase history and knows a deposit and its credit; the
 * payment for one is a row of this module's ledger. For a page of deposits
 * this reads the latest attempt of each, in one statement, and the methods
 * they name, in another: the tracking code a payer quotes, the attempt's own
 * status (a receipt waiting to be read is `CLAIMED`, which a deposit has no
 * word for), the method by the name the payer chose it by, and what an
 * operator told the payer when refusing it.
 *
 * A method that was deleted since still names the payments made through it.
 * An attempt started through the default provider names the provider.
 */
export async function depositPayments(
  depositIds: readonly string[],
): Promise<Map<string, DepositPaymentView>> {
  const latest = await findLatestPaymentTransactionsFor(WALLET_DEPOSIT_KIND, depositIds);
  const methodKeys = new Set<string>();
  for (const attempt of latest.values()) if (attempt.methodKey) methodKeys.add(attempt.methodKey);
  const methods = new Map(
    (await findPaymentMethodsByKeys([...methodKeys])).map((method) => [method.key, method]),
  );
  const views = new Map<string, DepositPaymentView>();
  for (const [depositId, attempt] of latest) {
    const method = attempt.methodKey ? (methods.get(attempt.methodKey) ?? null) : null;
    views.set(depositId, {
      trackingCode: attempt.trackingCode,
      status: attempt.status,
      method: {
        key: attempt.methodKey ?? attempt.providerKey,
        label: methodLabel(method, getPaymentProvider(attempt.providerKey)),
      },
      // 🔒 Only what a person wrote for the payer to read. A gateway's own
      // failure text is not a refusal, and is not shown as one.
      rejectReason: attempt.status === "FAILED" ? attempt.reason : null,
    });
  }
  return views;
}

/** Keyed for the unit that contributes it, as the top-up's payment is. */
export const depositPaymentsFromTheLedger = defineDecorator(WALLET_DEPOSIT_PAYMENTS, {
  key: "payments.wallet-deposit-payments",
  order: 100,
  decorate: () => (depositIds) => depositPayments(depositIds),
});
