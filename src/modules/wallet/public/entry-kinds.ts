import {
  defineStrategy,
  defineStrategySlot,
  type Strategy,
} from "../../../services/strategies/define.js";
import { strategyFor } from "../../../services/strategies/registry.js";

/**
 * What a ledger entry can be (M80 T80.3, D80.3).
 *
 * 1.0 had six kinds and a database enum to hold them: an adjustment, an order's
 * payment and its refund, cashback, a top-up and a transfer. A module that
 * charges for its own service needs to say "this debit paid for my lookup", and
 * three generic values could not tell two modules' charges apart in a report.
 * So a kind is an entry of this slot: a module declares the kinds it writes, an
 * entry of a kind nobody declared is refused when it is written, and two units
 * declaring one key do not compose.
 *
 * A kind's key is lower case (`order_payment`); the ledger stores it and the
 * API answers it in upper case (`ORDER_PAYMENT`), which is the form the six
 * released kinds already have. {@link storedKind} is the one place that says so.
 */
export interface WalletEntryKind {
  /**
   * Which way an entry of this kind may move a balance. `both` for a kind that
   * is the same fact in either direction (an adjustment, a transfer's two legs).
   */
  readonly direction: "credit" | "debit" | "both";
  /** The message key of the kind's name, as a statement shows it. */
  readonly labelKey: string;
  /**
   * How a person names the records entries of this kind are about, by the
   * reference's type and the ids: an order's number for an order's payment.
   * Optional; a kind without it shows a reference by its type and id alone,
   * and an id it does not answer for has no label. The wallet asks once per
   * kind for a page of entries, so one statement read costs one lookup per
   * kind on it, not one per entry.
   */
  readonly referenceLabels?: (
    type: string,
    ids: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
}

const DIRECTIONS: readonly string[] = ["credit", "debit", "both"];

function isWalletEntryKind(candidate: unknown): boolean {
  const kind = candidate as Partial<WalletEntryKind> | null;
  return (
    typeof kind === "object" &&
    kind !== null &&
    typeof kind.direction === "string" &&
    DIRECTIONS.includes(kind.direction) &&
    typeof kind.labelKey === "string" &&
    kind.labelKey.trim() !== "" &&
    (kind.referenceLabels === undefined || typeof kind.referenceLabels === "function")
  );
}

export const WALLET_ENTRY_KINDS = defineStrategySlot<WalletEntryKind>({
  id: "wallet.ledger.entryKind",
  since: "2.0.0",
  contractTest: "test/contract/wallet-entry-kinds.test.ts",
  description:
    "What a ledger entry is: the kinds of credit and debit a module writes, each with the direction it may move a balance and the name a statement shows.",
  defaultKey: "admin_adjust",
  implements: isWalletEntryKind,
});

/** The longest key a kind may have: what the ledger's column is read back into. */
export const WALLET_ENTRY_KIND_MAX_LENGTH = 64;

/** A kind of ledger entry, for a module's `strategies`. */
export function defineWalletEntryKind(
  kind: { key: string; label: string } & WalletEntryKind,
): Strategy<WalletEntryKind> {
  const { key, label, ...implementation } = kind;
  if (key.length > WALLET_ENTRY_KIND_MAX_LENGTH) {
    throw new Error(
      `Wallet entry kind "${key}": its key is longer than ${WALLET_ENTRY_KIND_MAX_LENGTH} characters.`,
    );
  }
  return defineStrategy(WALLET_ENTRY_KINDS, {
    key,
    label,
    implementation: Object.freeze(implementation),
  });
}

/** The form the ledger stores a kind in, and the API answers it in. */
export const storedKind = (key: string): string => key.toUpperCase();

/** The wallet's own kinds: what it writes with no other module's help. */
export const ADMIN_ADJUST_KIND = defineWalletEntryKind({
  key: "admin_adjust",
  label: "Adjustment",
  direction: "both",
  labelKey: "wallet.kind.admin_adjust",
});
export const DEPOSIT_KIND = defineWalletEntryKind({
  key: "deposit",
  label: "Top-up",
  direction: "credit",
  labelKey: "wallet.kind.deposit",
});
export const TRANSFER_KIND = defineWalletEntryKind({
  key: "transfer",
  label: "Transfer",
  direction: "both",
  labelKey: "wallet.kind.transfer",
});

/** A top-up taken back because the purchase behind it was refunded (M80 T80.5). */
export const DEPOSIT_REVERSAL_KIND = defineWalletEntryKind({
  key: "deposit_reversal",
  label: "Top-up reversed",
  direction: "debit",
  labelKey: "wallet.kind.deposit_reversal",
});

/**
 * A balance leaving an account that was absorbed into another, and arriving
 * on the survivor (M81 T81.12, D81.10). Two kinds and not `transfer`: a
 * transfer is something a person did between their own wallets, and a
 * statement that showed a merge as one would have the reader look for the
 * wallet it went to among an account's own.
 */
export const ACCOUNT_MERGE_OUT_KIND = defineWalletEntryKind({
  key: "account_merge_out",
  label: "Moved to the merged account",
  direction: "debit",
  labelKey: "wallet.kind.account_merge_out",
});
export const ACCOUNT_MERGE_IN_KIND = defineWalletEntryKind({
  key: "account_merge_in",
  label: "Moved from a merged account",
  direction: "credit",
  labelKey: "wallet.kind.account_merge_in",
});

export const WALLET_OWN_ENTRY_KINDS = [
  ADMIN_ADJUST_KIND,
  DEPOSIT_KIND,
  TRANSFER_KIND,
  DEPOSIT_REVERSAL_KIND,
  ACCOUNT_MERGE_OUT_KIND,
  ACCOUNT_MERGE_IN_KIND,
] as const;

const OWN: ReadonlyMap<string, WalletEntryKind> = new Map(
  WALLET_OWN_ENTRY_KINDS.map((kind) => [kind.key, kind.implementation]),
);

/**
 * The kind a stored name is, where a composed unit declares it. The wallet
 * answers for its own three without asking the registry, as every owner of a
 * slot does, so a script with nothing composed can still write an adjustment.
 */
export function walletEntryKind(stored: string): WalletEntryKind | undefined {
  const key = stored.toLowerCase();
  return OWN.get(key) ?? strategyFor(WALLET_ENTRY_KINDS, key);
}
