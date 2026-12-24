import { defineDecoratable } from "../../../services/decoration/define.js";

/**
 * The share of a transfer between two wallets of different currencies that is
 * kept as a fee, in percent (M80 T80.2).
 *
 * The wallet converts and moves the money; whether converting costs anything is
 * a commercial rule, and the wallet has none of its own. It charges nothing. A
 * module that sells something says what the fee is by wrapping this: commerce
 * answers with its sale rule, as it did when the wallet was a part of it.
 */
export type ConversionFeePercent = () => Promise<number>;

export const WALLET_CONVERSION_FEE = defineDecoratable<ConversionFeePercent>({
  id: "wallet.transfer.conversionFee",
  since: "2.0.0",
  contractTest: "test/contract/wallet-points.test.ts",
  description:
    "The percent kept as a fee when a customer moves money between two of their wallets in different currencies. The wallet answers 0; a module with a pricing rule for it answers with that rule.",
});

/** A charge or a hold a module is about to make, as a guard is shown it. */
export interface WalletChargeRequest {
  /** `charge` takes the money now; `hold` sets it aside for a capture. */
  readonly operation: "charge" | "hold";
  readonly userId: string;
  readonly walletId: string;
  readonly currencyCode: string;
  readonly amountMinor: number;
  /** The declared kind's key, in lower case. */
  readonly kind: string;
  readonly reference: { readonly type: string; readonly id: string };
}

/**
 * Whether a charge may be made at all (M80 T80.3): asked before the wallet is
 * locked and before the funds check, for every charge and hold a module makes
 * through `walletApi`. The wallet allows everything. A module that has a
 * reason to refuse (a limit per day, a service that is switched off, an
 * account under review) wraps this and throws its own error, with its own
 * key; the caller sees that error and nothing is written.
 *
 * A guard runs outside the lock, so it may read what it needs. It is not asked
 * about a repeat of a movement that was already made: that changes nothing.
 */
export type WalletChargeGuard = (charge: WalletChargeRequest) => Promise<void>;

export const WALLET_CHARGE_GUARD = defineDecoratable<WalletChargeGuard>({
  id: "wallet.charge.guard",
  since: "2.0.0",
  contractTest: "test/contract/wallet-points.test.ts",
  description:
    "Asked before every charge and hold a module makes through walletApi, ahead of the wallet lock and the funds check. The wallet allows all of them; a module refuses one by throwing its own error.",
});

/** One wallet a person is to have. */
export interface WalletPlan {
  readonly currencyCode: string;
  /** Unique among the person's wallets: opening is idempotent by it. */
  readonly code: string;
  readonly title: string;
  readonly purpose?: string | null;
  readonly isDefault?: boolean;
}

/**
 * Which wallets a person is given when their account is created, and on the
 * lazy read that backs it (M80 T80.3). The wallet answers with its two
 * settings: one wallet per configured currency, or none when provisioning is
 * off. A module with another idea of who gets which wallet (one per kind of
 * member, none until a profile is complete) wraps this and answers with its
 * own list, or adds to the wallet's.
 */
export type WalletProvisionPlan = (account: { userId: string }) => Promise<readonly WalletPlan[]>;

export const WALLET_PROVISION_PLAN = defineDecoratable<WalletProvisionPlan>({
  id: "wallet.provision.plan",
  since: "2.0.0",
  contractTest: "test/contract/wallet-points.test.ts",
  description:
    "The wallets a new account is given: by default one per currency in the wallet_auto_currencies setting, none when wallet_auto_provision is off. A module answers with its own list or adds to it.",
});

/**
 * A top-up, as whoever takes the payment is asked to start one for it. The
 * wallet has opened the deposit: what it credits is `amountMinor`, and what is
 * paid is `priceMinor`, which for a free amount is the same number in the
 * wallet's currency and for a product is the product's price, in a currency
 * of its own (M81 T81.9, D81.7).
 */
export interface TopUpPaymentRequest {
  readonly userId: string;
  readonly walletId: string;
  /** What reaches the wallet on confirmation. */
  readonly amountMinor: number;
  /** The PENDING deposit the payment is for. */
  readonly depositId: string;
  /** The payment method the buyer chose. Null: none was offered, and the instance's default takes it. */
  readonly methodKey: string | null;
  /** The page the buyer returns to after a gateway, as the client asked (#281). Checked where the payment starts. */
  readonly returnUrl?: string | null;
  /** What the buyer pays, as the deposit recorded it. */
  readonly priceMinor: number;
  readonly priceCurrencyCode: string;
}

/** How the buyer finishes paying: the four shapes a payment can be started in. */
export type TopUpNextStep =
  | { readonly kind: "redirect"; readonly redirectUrl: string }
  | {
      readonly kind: "client_secret";
      readonly clientSecret: string;
      readonly publishableKey: string;
    }
  | { readonly kind: "offline"; readonly instructions: string | null }
  | { readonly kind: "relay"; readonly reference: string };

/**
 * The payment that was started for the deposit. The shape is the payments
 * module's `PaymentSession`, written out here because the wallet does not
 * depend on payments: whoever answers hands back what it was given.
 */
export interface TopUpPaymentSession {
  readonly transactionId: string;
  readonly trackingCode: string;
  readonly status: string;
  /** What is being paid, which for a product is its price and not its credit. */
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly method: { readonly key: string; readonly label: string };
  readonly next: TopUpNextStep;
}

/**
 * How a top-up is paid for where the instance takes the money itself
 * (M80 T80.5): a free amount, and since M81 T81.9 a product sold by a payment
 * method.
 *
 * The wallet opens a deposit and credits it once; taking a payment needs a
 * payment provider, and the wallet has none. It answers `null`, and it does
 * not ask at all where nobody wraps this: nothing is opened, a free amount is
 * refused with `wallet.deposit_amount_unavailable`, and a product sold by
 * payment is not on sale. A module with a payment path wraps this, starts a
 * payment for the deposit it is handed and answers the session the client
 * finishes it with. The payments module does (M81 T81.7).
 *
 * A product bought at a STORE does not come here: its payment happens there,
 * and a receipt provider verifies it (`wallet.topUp.receiptProvider`).
 *
 * Until 2.0.0 the request named no deposit, and whoever answered opened one
 * and answered a card payment's client secret beside it
 * (`docs/upgrade-notes/top-up-products-by-payment.md`).
 */
export type TopUpPayment = (request: TopUpPaymentRequest) => Promise<TopUpPaymentSession | null>;

export const WALLET_TOP_UP_PAYMENT = defineDecoratable<TopUpPayment>({
  id: "wallet.topUp.payment",
  since: "2.0.0",
  contractTest: "test/contract/wallet-points.test.ts",
  description:
    "Starts the payment for a top-up the instance takes the money for itself: a free amount, or a product sold by a payment method. The wallet opens the deposit and hands it over with the method the buyer chose and the price; a module with a payment path starts the payment and answers its session. The wallet answers null, and where nobody wraps this a free amount is refused and such a product is not on sale.",
});

/**
 * The payment a deposit is being paid by, as a purchase history shows it
 * (M81 T81.10).
 */
export interface DepositPaymentView {
  /** The number a payer quotes for the payment. Null where the payment has none. */
  readonly trackingCode: string | null;
  /** The payment's own status, which says more than the deposit's: a receipt waiting to be read is one. */
  readonly status: string;
  /** The method the payer chose, by the name they chose it by; the provider where they chose none. */
  readonly method: { readonly key: string; readonly label: string };
  /** What the payer was told when a person refused the payment. */
  readonly rejectReason: string | null;
}

/**
 * How deposits were paid for, for the ones that were paid through the
 * instance (M81 T81.10): asked once for a page of deposits, answered by
 * deposit id, with the LATEST payment of each.
 *
 * The wallet shows a person what they bought and shows staff every deposit,
 * and half of what either wants to read is not the wallet's: the tracking
 * code of the payment, whether its receipt is still waiting, why an operator
 * refused it. Those are rows of whoever took the payment, and the wallet does
 * not depend on them. It answers with nothing, and a deposit then shows what
 * the wallet itself knows. A module with a payment path wraps this and
 * answers from its own records; the payments module does.
 *
 * A deposit absent from the answer has no payment: it was bought at a store,
 * or nobody here takes payments.
 */
export type DepositPayments = (
  depositIds: readonly string[],
) => Promise<ReadonlyMap<string, DepositPaymentView>>;

export const WALLET_DEPOSIT_PAYMENTS = defineDecoratable<DepositPayments>({
  id: "wallet.deposit.payments",
  since: "2.0.0",
  contractTest: "test/contract/wallet-points.test.ts",
  description:
    "The latest payment of each of a page of deposits, by deposit id: its tracking code, its status, the method it was started through and the reason a person refused it. Read by the purchase history a person and staff are shown. The wallet answers with none; a module with a payment path answers from its own records.",
});
