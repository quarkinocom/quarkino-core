import { defineWalletEntryKind } from "../../modules/wallet/public/index.js";

/**
 * The ledger entries the shop writes (M80 T80.3): an order paid from a wallet,
 * a refund to one, and cashback. They were three of the wallet's six kinds
 * while the wallet was a part of commerce, and their stored names are the same.
 */
export const COMMERCE_WALLET_ENTRY_KINDS = [
  defineWalletEntryKind({
    key: "order_payment",
    label: "Order payment",
    direction: "debit",
    labelKey: "order.wallet_payment",
  }),
  defineWalletEntryKind({
    key: "order_refund",
    label: "Order refund",
    direction: "credit",
    labelKey: "order.wallet_refund",
  }),
  defineWalletEntryKind({
    key: "cashback",
    label: "Cashback",
    direction: "credit",
    labelKey: "order.wallet_cashback",
  }),
] as const;
