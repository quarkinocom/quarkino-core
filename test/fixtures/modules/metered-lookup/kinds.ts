import { defineWalletEntryKind } from "../../../../src/modules/wallet/public/index.js";

/**
 * What the module writes in a wallet's ledger. An entry of a kind nobody
 * declared is refused, so a module declares each kind it writes, with the
 * direction it may be written in and the key of its name in the statement.
 */
export const LOOKUP_FEE_KIND = defineWalletEntryKind({
  key: "lookup_fee",
  label: "Lookup",
  direction: "debit",
  labelKey: "metered_lookup.kind.fee",
});
