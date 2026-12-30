import { resolveMessage } from "../../../i18n/message-catalog.js";
import { ADMIN_ADJUST_KIND, storedKind } from "./entry-kinds.js";

/**
 * What the system itself writes as an entry's `reason`: every sentence of it,
 * and nothing a person typed. What writes an entry takes its words from here
 * (`test/unit/wallet-entry-reasons.test.ts` refuses a literal), and what shows
 * one asks {@link tellEntryReason}.
 *
 * 🔴 These are the ledger's stored words. An entry is never rewritten, so a
 * sentence here is never edited or removed, only added to: change what a
 * reader sees in the catalogue, under {@link ENTRY_REASON_MESSAGE_KEYS}.
 */
export const WALLET_ENTRY_REASON = {
  topUp: "wallet top-up",
  topUpRefunded: "top-up refunded",
  transfer: "wallet transfer",
  conversion: "wallet conversion",
  accountMerge: "account merge",
  /** Written on the hold a checkout places, and carried to the debit it becomes. */
  checkout: "checkout",
} as const;
export type WalletEntryReason = (typeof WALLET_ENTRY_REASON)[keyof typeof WALLET_ENTRY_REASON];

/** The message each stored sentence is told with. */
export const ENTRY_REASON_MESSAGE_KEYS: Readonly<Record<WalletEntryReason, string>> = {
  "wallet top-up": "wallet.entry_reason.top_up",
  "top-up refunded": "wallet.entry_reason.top_up_refunded",
  "wallet transfer": "wallet.entry_reason.transfer",
  "wallet conversion": "wallet.entry_reason.conversion",
  "account merge": "wallet.entry_reason.account_merge",
  checkout: "wallet.entry_reason.checkout",
};

const isSystemReason = (reason: string): reason is WalletEntryReason =>
  Object.hasOwn(ENTRY_REASON_MESSAGE_KEYS, reason);

/**
 * An entry's reason as its reader is told it: the system's own words in
 * `locale`, anybody else's as they were written. An adjustment's reason is
 * always an operator's, so it is never replaced, whatever it says.
 */
export function tellEntryReason(
  entry: { kind: string; reason: string | null },
  locale: string,
): string | null {
  const { kind, reason } = entry;
  if (reason === null || kind === storedKind(ADMIN_ADJUST_KIND.key)) return reason;
  return isSystemReason(reason)
    ? resolveMessage(ENTRY_REASON_MESSAGE_KEYS[reason], locale)
    : reason;
}
