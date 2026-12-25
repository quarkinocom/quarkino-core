import type { Contributions } from "../contributions.js";
import { capabilitiesNamed } from "../../services/authz/capability-registry.js";
import { walletEvents } from "../../services/notifications/events/wallet.events.js";
import { walletsForNewAccounts } from "../../services/wallet/new-account.decorator.js";
import { walletBalancesMergeStep } from "../../services/wallet/account-merge.step.js";
import { balancesOfPerson } from "../../services/wallet/person-summary.js";
import { WALLET_TRANSLATABLES } from "../../services/wallet/wallet.translatables.js";
import { cafebazaarReceiptProvider } from "../../services/wallet/stores/cafebazaar.receipt-provider.js";
import { WALLET_ENTRY_KINDS, WALLET_OWN_ENTRY_KINDS } from "./public/entry-kinds.js";
import { WALLET_ENTRY_APPENDED, WALLET_HOLD_EXPIRED } from "./public/events.js";
import {
  WALLET_CHARGE_GUARD,
  WALLET_CONVERSION_FEE,
  WALLET_DEPOSIT_PAYMENTS,
  WALLET_PROVISION_PLAN,
  WALLET_TOP_UP_PAYMENT,
} from "./public/points.js";
import { NO_RECEIPT_PROVIDER, WALLET_RECEIPT_PROVIDERS } from "./public/receipt-providers.js";

/**
 * The wallet's domain registries (M80 T80.2): what it tells a customer about,
 * the one capability that is its own, the moment it adds to, and the one it
 * lets another module answer.
 */
export const WALLET_DOMAIN = {
  notificationEvents: [...walletEvents],
  // Crediting or debiting a balance by hand is its own grant (#1011): reading a
  // wallet, opening one and freezing one stay on the kernel's `users:manage`.
  // M81 T81.10: and reading the deposits of every wallet, the whole grant of a
  // desk that finds a top-up and opens no account. `users:manage` reaches the
  // same list.
  capabilities: capabilitiesNamed(["wallet_adjust:manage", "wallet_deposits:view"]),
  // M76 T76.2: a new account is given its wallets where it is created, which
  // the doors that create one do not name.
  decorators: [walletsForNewAccounts],
  // What converting between a customer's wallets costs: nothing here, and
  // whatever a module with a pricing rule says.
  // M80 T80.3: and two more a project answers for itself, whether a charge may
  // be made at all and which wallets a new account is given.
  // M80 T80.5: and how a top-up of a free amount is paid for, which needs a
  // payment path the wallet does not have.
  // M81 T81.10: and how a deposit was paid for, which a purchase history
  // shows and only whoever took the payment knows.
  decoratables: [
    WALLET_CONVERSION_FEE,
    WALLET_CHARGE_GUARD,
    WALLET_PROVISION_PLAN,
    WALLET_TOP_UP_PAYMENT,
    WALLET_DEPOSIT_PAYMENTS,
  ],
  // M80 T80.3: what a ledger entry can be. A module adds the kinds it writes;
  // these three are the ones the wallet writes with nobody's help.
  // The two facts it states: money moved, and a hold nobody resolved was given back.
  domainEvents: [WALLET_ENTRY_APPENDED, WALLET_HOLD_EXPIRED],
  // M80 T80.5: who verifies the receipt of a top-up bought at a store. The
  // wallet's own knows no store; a project adds the one it sells through.
  // M80 T80.13: and one store ships here, as a payment gateway ships with the
  // shop: declared in every instance, and connected only where its settings are.
  strategySlots: [WALLET_ENTRY_KINDS, WALLET_RECEIPT_PROVIDERS],
  strategies: [...WALLET_OWN_ENTRY_KINDS, NO_RECEIPT_PROVIDER, cafebazaarReceiptProvider],
  // M81 T81.9: a top-up product's name and description, which a buyer reads
  // on the list in their own language.
  translatables: WALLET_TRANSLATABLES,
  // M81 T81.12: what a merge of two accounts does with a balance: it moves
  // through the ledger, or the merge does not happen.
  accountMergeSteps: [walletBalancesMergeStep],
  // #222: what a person's wallets hold, on their page.
  personSummaries: [balancesOfPerson],
} satisfies Contributions;
