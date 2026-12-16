import { defineDomainEvent } from "../../../services/events/define.js";

/**
 * The facts the wallet states (M80 T80.3). A module imports an event from here
 * to type its handler; the handler runs after the transaction that stated the
 * fact has committed, and cannot change it.
 */

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;
const KEY = { type: "string", minLength: 1, maxLength: 100 } as const;
const REFERENCE_ID = { type: "string", minLength: 1, maxLength: 191 } as const;
const AMOUNT = { type: "integer", minimum: 0 } as const;

export interface WalletEntryAppendedPayload {
  readonly entryId: string;
  readonly walletId: string;
  /** The person whose wallet it is; absent for a wallet no person owns. */
  readonly userId?: string;
  readonly direction: "CREDIT" | "DEBIT";
  readonly amountMinor: number;
  /** The entry's kind, as the ledger stores it (`ORDER_PAYMENT`). */
  readonly kind: string;
  readonly balanceAfterMinor: number;
  readonly referenceType?: string;
  readonly referenceId?: string;
}

/**
 * An entry was written to a wallet's ledger: money came in or went out. Stated
 * with the entry, once, whoever wrote it; a repeat of a movement that was
 * already made states nothing.
 */
export const WALLET_ENTRY_APPENDED = defineDomainEvent<WalletEntryAppendedPayload>({
  key: "wallet.entry.appended",
  since: "2.0.0",
  contractTest: "test/integration/wallet-events.test.ts",
  description: "An entry was written to a wallet's ledger: a credit or a debit.",
  schema: {
    type: "object",
    required: ["entryId", "walletId", "direction", "amountMinor", "kind", "balanceAfterMinor"],
    additionalProperties: false,
    properties: {
      entryId: ID,
      walletId: ID,
      userId: ID,
      direction: { type: "string", enum: ["CREDIT", "DEBIT"], maxLength: 6 },
      amountMinor: AMOUNT,
      kind: KEY,
      balanceAfterMinor: { type: "integer" },
      referenceType: KEY,
      referenceId: REFERENCE_ID,
    },
  },
});

export interface WalletHoldExpiredPayload {
  readonly holdId: string;
  readonly walletId: string;
  readonly amountMinor: number;
  readonly referenceType?: string;
  readonly referenceId?: string;
}

/**
 * A hold outlived its time and was given back by the sweep: whoever placed it
 * neither captured nor released it. The module whose record the reference
 * names reacts to this to mark that record as not paid for.
 */
export const WALLET_HOLD_EXPIRED = defineDomainEvent<WalletHoldExpiredPayload>({
  key: "wallet.hold.expired",
  since: "2.0.0",
  contractTest: "test/integration/wallet-events.test.ts",
  description: "A hold nobody captured or released in time was given back by the sweep.",
  schema: {
    type: "object",
    required: ["holdId", "walletId", "amountMinor"],
    additionalProperties: false,
    properties: {
      holdId: ID,
      walletId: ID,
      amountMinor: AMOUNT,
      referenceType: KEY,
      referenceId: REFERENCE_ID,
    },
  },
});
