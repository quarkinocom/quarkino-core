import { global_, retained } from "../../data/models/classify.js";
import { defineModel, type ModelDeclaration } from "../../data/models/define.js";

/**
 * Why a column does not move when two accounts are merged (M81 T81.12), where
 * the reason is the same for many models.
 */
const MERGE_ACTED =
  "names the operator who acted, not whose the row is: who did a thing does not change when their account is absorbed.";

/**
 * The tables the wallet module owns, each classified in every registry that
 * governs data (M72 T72.7; moved here with the wallet in M80 T80.2): who owns a
 * row, whether it is about a person, when it may be deleted, and its export
 * section. The decisions and their reasons are the ones commerce's file held.
 *
 * The registries read these whether or not the module is enabled: its tables
 * exist either way, and hold what they hold.
 */
export const WALLET_MODELS: readonly ModelDeclaration[] = Object.freeze([
  defineModel({
    model: "Wallet",
    merge: { step: "wallet.balances" },
    mergeBecause:
      "money: a balance moves only through the ledger, as a pair of entries; the wallet and its history stay the absorbed account's, at zero.",
    scope: global_(
      "owner decision (2026-08-24): one balance across the whole storefront. This instance is a single shop whose organisations own CONTENT, not a marketplace of sellers — so credit is the instance's liability and is spendable anywhere.",
    ),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "ownerUserId" },
      export: "full",
      erase: "retain",
      reason:
        "a balance is a liability the instance owes and the ledger below is its accounting trail. Same ground as `Order`, owner-confirmed 2026-08-26.",
    },
    retention: retained(),
    exportSection: "wallets",
  }),
  defineModel({
    model: "WalletDeposit",
    scope: global_("owner decision (2026-08-24): part of an instance-wide wallet."),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Wallet", through: "wallet" },
      export: "full",
      erase: "retain",
      reason: "money the person paid in, and the receipt for it — see `Wallet`.",
    },
    retention: retained("money moved."),
    exportSection: "wallets",
  }),
  defineModel({
    model: "WalletTopUpProduct",
    scope: global_(
      "what the INSTANCE sells as wallet credit (M80 T80.5): the wallet is instance-wide, and so is the list of top-ups a person can buy into it.",
    ),
    personalData: {
      holds: "none",
      because:
        "a product: an amount of credit, a price and a store's product id. It names nobody; who bought one is `WalletDeposit`.",
    },
    retention: retained(
      "deposits point at the product they bought, and a deposit is money that moved. A product is switched off, never deleted.",
    ),
  }),
  defineModel({
    model: "WalletHold",
    scope: global_("owner decision (2026-08-24): part of an instance-wide wallet."),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Wallet", through: "wallet" },
      export: "full",
      erase: "retain",
      reason: "a claim against a balance — see `Wallet`.",
    },
    retention: retained(),
    exportSection: "wallets",
  }),
  defineModel({
    model: "WalletLedgerEntry",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: global_(
      "owner decision (2026-08-24): part of an instance-wide wallet; the ledger cannot be narrower than the balance it explains.",
    ),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Wallet", through: "wallet" },
      export: "full",
      erase: "retain",
      reason: "the accounting trail itself — see `Wallet`.",
    },
    retention: retained("a ledger. An entry that can disappear is not a ledger."),
    exportSection: "wallets",
  }),
]);
