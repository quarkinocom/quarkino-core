import { definePaymentProvider } from "../../../src/services/payments/providers/define.js";
import type {
  PaymentProvider,
  PaymentReturnOutcome,
  RefundReference,
} from "../../../src/services/payments/providers/types.js";

/**
 * Three payment providers with no network (M81 T81.8), one for each way a
 * payment that is not a card's can finish: a REDIRECT gateway the browser
 * comes back from, an OFFLINE path a receipt proves, and a RELAY another party
 * reports. They stand in wherever a test would otherwise call a gateway, and
 * a module contributes them through `paymentProviders` as it would a real one.
 *
 * The redirect gateway keeps a book of its own: what it was asked for, and
 * what a test then says the payer did there. `completeReturn` answers from
 * that book and never from the browser's query, which is the rule a real
 * provider is held to.
 */

const noRefund = (): Promise<RefundReference> =>
  Promise.resolve({ kind: "none", reason: "a fixture gateway moves no money to give back" });

interface GatewayEntry {
  amountMinor: number;
  currencyCode: string;
  state: "open" | "paid" | "cancelled" | "failed";
  paid?: { amountMinor: number; currencyCode: string };
}

/** The redirect gateway's own book, and how a test plays the payer at it. */
export const fixtureGateway = {
  book: new Map<string, GatewayEntry>(),
  /** How many payments any fixture provider was asked to start. */
  starts: 0,
  reset(): void {
    this.book.clear();
    this.starts = 0;
  },
  /** The payer paid at the gateway: what was asked for, unless the test says otherwise. */
  pay(ref: string, paid: { amountMinor?: number; currencyCode?: string } = {}): void {
    const entry = this.book.get(ref);
    if (!entry) throw new Error(`fixtureGateway: nothing was started under ${ref}`);
    entry.state = "paid";
    entry.paid = {
      amountMinor: paid.amountMinor ?? entry.amountMinor,
      currencyCode: paid.currencyCode ?? entry.currencyCode,
    };
  },
  cancel(ref: string): void {
    const entry = this.book.get(ref);
    if (entry) entry.state = "cancelled";
  },
  decline(ref: string): void {
    const entry = this.book.get(ref);
    if (entry) entry.state = "failed";
  },
};

/** A currency no fixture provider settles, for the refusal before any gateway call. */
export const UNSUPPORTED_CURRENCY = "XTS";
const supportsCurrency = (code: string) => code.toUpperCase() !== UNSUPPORTED_CURRENCY;

export const REDIRECT_PROVIDER_KEY = "fixture_redirect";
export const OFFLINE_PROVIDER_KEY = "fixture_offline";
export const RELAY_PROVIDER_KEY = "fixture_relay";

export const fixtureRedirectProvider: PaymentProvider = definePaymentProvider({
  key: REDIRECT_PROVIDER_KEY,
  label: "Fixture redirect gateway",
  supportsCurrency,
  supportsRefund: false,
  supportsReturn: true,

  startPayment(input) {
    fixtureGateway.starts += 1;
    const providerRef = `fxr_${input.reference}`;
    if (!fixtureGateway.book.has(providerRef)) {
      fixtureGateway.book.set(providerRef, {
        amountMinor: input.amountMinor,
        currencyCode: input.currencyCode,
        state: "open",
      });
    }
    return Promise.resolve({
      kind: "redirect",
      redirectUrl: `https://gateway.example.test/pay/${providerRef}`,
      providerRef,
      status: "started",
    });
  },

  // 🔒 The query names WHICH payment the browser says it is back from, and
  // nothing else in it is read: `paid=1` on the URL is whoever typed it.
  completeReturn(input): Promise<PaymentReturnOutcome> {
    const ref = (input.query["ref"] ?? "").trim();
    const entry = ref ? fixtureGateway.book.get(ref) : undefined;
    if (!entry) {
      return Promise.resolve({ kind: "unattributable", reason: "the gateway knows no such ref" });
    }
    switch (entry.state) {
      case "paid":
        return Promise.resolve({
          kind: "confirmed",
          providerRef: ref,
          status: "paid",
          bankRef: `bank-${ref}`,
          amountMinor: entry.paid!.amountMinor,
          currencyCode: entry.paid!.currencyCode,
        });
      case "failed":
        return Promise.resolve({ kind: "failed", providerRef: ref, reason: "declined" });
      case "cancelled":
        return Promise.resolve({ kind: "cancelled", providerRef: ref, status: "cancelled" });
      default:
        // Started and not paid: the browser came back early, or somebody is
        // guessing. Nothing is attributed, so nothing is recorded.
        return Promise.resolve({ kind: "unattributable", reason: "not paid at the gateway" });
    }
  },

  refund: noRefund,
});

export const fixtureOfflineProvider: PaymentProvider = definePaymentProvider({
  key: OFFLINE_PROVIDER_KEY,
  label: "Fixture bank transfer",
  supportsCurrency,
  supportsRefund: false,
  startPayment(input) {
    fixtureGateway.starts += 1;
    return Promise.resolve({
      kind: "none",
      providerRef: `fxo_${input.reference}`,
      status: "awaiting_receipt",
    });
  },
  refund: noRefund,
});

export const fixtureRelayProvider: PaymentProvider = definePaymentProvider({
  key: RELAY_PROVIDER_KEY,
  label: "Fixture messenger invoice",
  supportsCurrency,
  supportsRefund: false,
  startPayment(input) {
    fixtureGateway.starts += 1;
    return Promise.resolve({
      kind: "relay",
      providerRef: `fxi_${input.reference}`,
      status: "invoice_sent",
    });
  },
  refund: noRefund,
});

export const FIXTURE_PAYMENT_PROVIDERS: readonly PaymentProvider[] = [
  fixtureRedirectProvider,
  fixtureOfflineProvider,
  fixtureRelayProvider,
];
