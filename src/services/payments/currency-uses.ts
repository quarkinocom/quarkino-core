import { counted, defineCurrencyUse } from "../currency/uses/define.js";

/** Payments: a pending or claimed one is money in flight. */
export const paymentTransactionCurrencyUse = defineCurrencyUse({
  key: "payments.payment-transactions",
  guards: ["deactivate", "minorUnit"],
  async find({ code, change }, db) {
    const count = await db.paymentTransaction.count({
      where: {
        currencyCode: code,
        ...(change === "deactivate" ? { status: { in: ["PENDING", "CLAIMED"] } } : {}),
      },
    });
    return counted("paymentTransactions", count);
  },
});

/** What the payments module keeps in a currency (M76 T76.2; its own since M81 T81.7). */
export const PAYMENTS_CURRENCY_USES = [paymentTransactionCurrencyUse];
