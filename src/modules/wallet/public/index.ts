/**
 * What another module may use of the wallet (M80 T80.2).
 *
 * A module that depends on `wallet` imports from here and from nowhere else
 * under the wallet (`deps:check` holds it). Money is moved through
 * `walletApi` and through nothing else: the ledger's own functions are not
 * exported, and the shop, which called them while the wallet was a part of
 * it, uses the contract every other module does (M80 T80.3).
 */

// Which wallet a checkout would pay from, and what it has to spend.
export { WALLET_FEATURE, resolveCheckoutWallet } from "../../../services/wallet/wallet.service.js";

// A top-up, as the ledger sees it: opened by the wallet, paid for by whoever
// has a payment path, credited once on confirmation.
export { attachDepositIntent } from "../../../repositories/wallet/wallet-deposit.repository.js";
export {
  RELATED_TYPE_DEPOSIT,
  closeDepositUnlessBeingPaid,
  creditConfirmedDepositInTx,
  creditPaidDeposit,
  failWalletDeposit,
  findOpenDeposit,
  notifyDepositCredited,
  openWalletDeposit,
  type DepositCredit,
  type OpenDepositInput,
} from "../../../services/wallet/wallet-deposit.service.js";

// The contract: charge, credit, refund, hold and capture, by owner and by key.
export {
  walletApi,
  type CaptureDetail,
  type HoldOptions,
  type RefundChargeInput,
  type WalletApi,
  type WalletCapture,
  type WalletHoldResult,
  type WalletMove,
  type WalletMoveInput,
  type WalletOwner,
  type WalletReference,
  type WithChargeOptions,
} from "./api.js";

// What a ledger entry can be, and how a module adds a kind of its own.
export {
  WALLET_ENTRY_KINDS,
  defineWalletEntryKind,
  storedKind,
  type WalletEntryKind,
} from "./entry-kinds.js";

// The words the system writes as an entry's reason, each told in the reader's language.
export { WALLET_ENTRY_REASON, type WalletEntryReason } from "./entry-reasons.js";

// The facts the wallet states, for a module's handlers.
export {
  WALLET_ENTRY_APPENDED,
  WALLET_HOLD_EXPIRED,
  type WalletEntryAppendedPayload,
  type WalletHoldExpiredPayload,
} from "./events.js";

// Where another module answers for the wallet.
export {
  WALLET_CHARGE_GUARD,
  WALLET_CONVERSION_FEE,
  WALLET_DEPOSIT_PAYMENTS,
  WALLET_PROVISION_PLAN,
  WALLET_TOP_UP_PAYMENT,
  type ConversionFeePercent,
  type DepositPaymentView,
  type DepositPayments,
  type TopUpNextStep,
  type TopUpPayment,
  type TopUpPaymentRequest,
  type TopUpPaymentSession,
  type WalletChargeGuard,
  type WalletChargeRequest,
  type WalletPlan,
  type WalletProvisionPlan,
} from "./points.js";

// Who verifies the receipt of a top-up bought at a store, and what a provider
// reports when a store refunds one later.
export {
  WALLET_RECEIPT_PROVIDERS,
  defineReceiptProvider,
  type ReceiptProvider,
  type ReceiptRequest,
  type ReceiptVerdict,
} from "./receipt-providers.js";
export {
  reportTopUpRefund,
  reportDepositGatewayRefund,
  type DepositGatewayRefund,
  type TopUpRefundOutcome,
  type TopUpRefundReport,
} from "../../../services/wallet/wallet-top-up.service.js";
