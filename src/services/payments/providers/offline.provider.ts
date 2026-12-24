import type {
  PaymentProvider,
  PaymentRefundInput,
  PaymentStartInput,
  PaymentStartResult,
  RefundReference,
} from "./types.js";

/**
 * The offline / manual payment provider (M29 T29.25) — a bank transfer, a cash
 * deposit, any path the money moves through OUTSIDE a gateway. It is the twin of
 * the shipping "manual" carrier: it moves no money itself. `startPayment` opens
 * an attempt that is `none` (there is nothing for the browser to finish) and
 * leaves it awaiting a receipt; a human confirms it later. `refund` is a no-op
 * for the same reason — an offline refund is a bank action an operator performs
 * by hand, and this only records that it is owed.
 *
 * Being a real provider means an offline path travels the SAME ledger, tracking
 * code, and admin surface as Stripe — the abstraction pays off precisely here.
 */
export const offlinePaymentProvider: PaymentProvider = {
  key: "offline",
  label: "Offline / bank transfer",
  registrations: [],

  startPayment(input: PaymentStartInput): Promise<PaymentStartResult> {
    // Our own transaction id is the reference; there is no gateway to mint one.
    return Promise.resolve({
      kind: "none",
      providerRef: `offline:${input.reference}`,
      status: "awaiting_receipt",
    });
  },

  /**
   * No (M48 T48.4a AC3), and said out loud.
   *
   * There is no gateway behind this provider, so there is nothing that could
   * hold a mandate and nothing that could be charged off-session. Declaring
   * `false` is what makes the membership service refuse with a typed error
   * naming this provider, instead of the alternative: returning a mandate that
   * cannot be charged, and discovering it a month later as a renewal that
   * silently did not happen.
   *
   * An instance that settles by bank transfer can still SELL memberships. What
   * it cannot do is renew them automatically, and the customer is told that
   * rather than finding out.
   */
  supportsMandates: false,

  refund(_input: PaymentRefundInput): Promise<RefundReference> {
    // No gateway to call — the operator returns the money by hand; we only
    // record that a refund is due (the order workflow already did).
    //
    // And it says so rather than returning an absence (#677 AC3). There is
    // nothing here that could mint a reference, which is a different fact from
    // a call that has not answered yet, and the attempt row keeps the two
    // apart only because this branch is declared.
    return Promise.resolve({
      kind: "none",
      reason:
        "an offline refund is a bank action an operator performs; there is no gateway to name it",
    });
  },
};
