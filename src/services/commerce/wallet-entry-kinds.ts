import { defineWalletEntryKind } from "../../modules/wallet/public/index.js";
import { orderNumbersByIds } from "../../repositories/order/order.repository.js";

/** The number of each order an entry is about; a reference to anything else has none. */
const orderNumbers = (type: string, ids: readonly string[]) =>
  type === "order" ? orderNumbersByIds(ids) : Promise.resolve(new Map<string, string>());

/**
 * The ledger entries the shop writes (M80 T80.3): an order paid from a wallet,
 * a refund to one, and cashback. They were three of the wallet's six kinds
 * while the wallet was a part of commerce, and their stored names are the same.
 *
 * Each names the order it is about by its number, the one on the buyer's email
 * and order page, so a statement line reads "Order payment, ORD-1042" and not
 * an id nobody was ever shown.
 */
export const COMMERCE_WALLET_ENTRY_KINDS = [
  defineWalletEntryKind({
    key: "order_payment",
    label: "Order payment",
    direction: "debit",
    labelKey: "order.wallet_payment",
    referenceLabels: orderNumbers,
  }),
  defineWalletEntryKind({
    key: "order_refund",
    label: "Order refund",
    direction: "credit",
    labelKey: "order.wallet_refund",
    referenceLabels: orderNumbers,
  }),
  defineWalletEntryKind({
    key: "cashback",
    label: "Cashback",
    direction: "credit",
    labelKey: "order.wallet_cashback",
    referenceLabels: orderNumbers,
  }),
] as const;
