import { counted, defineCurrencyUse } from "../currency/uses/define.js";

/**
 * Wallets. A balance is spent or paid out only in its currency, so a wallet
 * holding one forbids switching the currency off; its ledger and holds are in
 * the wallet's currency, held by this check.
 */
export const walletCurrencyUse = defineCurrencyUse({
  key: "wallet.wallets",
  guards: ["deactivate", "minorUnit"],
  async find({ code, change }, db) {
    const count = await db.wallet.count({
      where: {
        currencyCode: code,
        ...(change === "deactivate" ? { balanceMinor: { not: 0 } } : {}),
      },
    });
    return counted("wallets", count);
  },
});

/**
 * A top-up: a pending one settles into a wallet in its currency. And the price
 * a product's deposit recorded is an amount in a currency of its own
 * (M81 T81.9), which a payment for it is still owed in.
 */
export const walletDepositCurrencyUse = defineCurrencyUse({
  key: "wallet.deposits",
  guards: ["deactivate", "minorUnit"],
  async find({ code, change }, db) {
    const count = await db.walletDeposit.count({
      where: {
        OR: [{ currencyCode: code }, { priceCurrencyCode: code }],
        ...(change === "deactivate" ? { status: "PENDING" } : {}),
      },
    });
    return counted("walletDeposits", count);
  },
});

/**
 * A top-up product (M80 T80.5): its credit is an amount in its currency and
 * its price an amount in the price's, which may be another (M81 T81.9). One
 * that is on sale would open deposits in a currency that is off, or ask a
 * payment in one, so it forbids switching either off; one switched off rests.
 */
export const walletTopUpProductCurrencyUse = defineCurrencyUse({
  key: "wallet.top-up-products",
  guards: ["deactivate", "minorUnit"],
  async find({ code, change }, db) {
    const count = await db.walletTopUpProduct.count({
      where: {
        OR: [{ currencyCode: code }, { priceCurrencyCode: code }],
        ...(change === "deactivate" ? { enabled: true } : {}),
      },
    });
    return counted("walletTopUpProducts", count);
  },
});

/** What the wallet module keeps in a currency (M76 T76.2; its own since M80 T80.2). */
export const WALLET_CURRENCY_USES = [
  walletCurrencyUse,
  walletDepositCurrencyUse,
  walletTopUpProductCurrencyUse,
];
