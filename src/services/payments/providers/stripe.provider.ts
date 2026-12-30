import {
  cancelPaymentIntent,
  chargeOffSession,
  createPaymentIntent,
  createSetupIntent,
  detachPaymentMethod,
  getPublishableKey,
  refundPaymentIntent,
  retrievePaymentIntent,
  retrievePaymentMethodFromIntent,
  retrievePaymentMethodFromSetupIntent,
} from "../../../lib/stripe/stripe.js";
import { StripeError } from "../../../lib/stripe/error.js";
import { logger } from "../../../lib/logger.js";
import { gatewayRefused } from "./iran/gateway.js";
import { unreachable } from "./iran/transport.js";
import type {
  AuthorisedMandate,
  MandateAuthorisationInput,
  MandateChargeInput,
  MandateChargeOutcome,
  PaymentProvider,
  PaymentRefundInput,
  PaymentStartInput,
  PaymentStartResult,
  RefundReference,
} from "./types.js";

/**
 * Stripe's decline codes that will never succeed on a retry (M48 T48.4a AC5).
 *
 * The list is short and deliberately conservative: anything NOT here is treated
 * as a soft decline and retried on the dunning schedule. That is the safe
 * direction — misclassifying a permanent failure as temporary costs a few
 * pointless retries, while misclassifying a temporary one as permanent throws
 * away a paying customer over a card that was briefly blocked while they were
 * abroad.
 */
const HARD_DECLINE_CODES = new Set([
  "stolen_card",
  "lost_card",
  "pickup_card",
  "card_not_supported",
  "currency_not_supported",
  "invalid_account",
  "account_closed",
  "no_account",
  "revocation_of_authorization",
  "revocation_of_all_authorizations",
  "transaction_not_allowed",
]);

/** What a key the instance got wrong is answered with: unknown, or not allowed to do this. */
const CONFIGURATION_STATUSES = new Set([401, 403]);

/**
 * A call a payer waits for, its failure said as the other gateways' is: 502 where
 * Stripe did not answer or could not serve, 400 where it refused, with its code
 * in the log and its words nowhere. Charges, refunds and cancellations keep
 * Stripe's own error, which their callers read.
 */
async function answered<T>(stage: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!(error instanceof StripeError)) throw error;
    const { status, code } = error;
    if (status === null || status === 429 || status >= 500) {
      logger.warn({ gateway: "stripe", stage, status, code }, "payment gateway: no answer");
      throw unreachable();
    }
    throw gatewayRefused("stripe", stage, code ?? status, CONFIGURATION_STATUSES.has(status));
  }
}

/**
 * The Stripe payment provider (M29 T29.24) — the first, and today the only,
 * online provider. It is a THIN adapter over `lib/stripe`: the money-moving code
 * still lives there, this only maps the generic port onto it. That is what keeps
 * the abstraction honest — swapping in PayPal is another file like this one, not
 * a change to checkout.
 *
 * The card is entered on Stripe's side and completed with the returned client
 * secret; we never see it. A payment carries its `orderId`/`depositId` as Stripe
 * metadata so the webhook can find the record it belongs to.
 */
export const stripePaymentProvider: PaymentProvider = {
  key: "stripe",
  label: "Stripe",

  async startPayment(input: PaymentStartInput): Promise<PaymentStartResult> {
    const intent = await answered("start", async () => {
      // The key the browser finishes with, asked for first: without it the
      // payment would be begun at Stripe and nobody could pay it.
      getPublishableKey();
      return createPaymentIntent({
        amountCents: input.amountMinor,
        currency: input.currencyCode,
        // The order/deposit id travels as metadata; the reference is the fallback
        // so a payment is never sent to Stripe with no way back to its record.
        orderId: input.metadata?.orderId ?? input.reference,
        ...(input.metadata ? { metadata: input.metadata } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        // The customer's agreement to be charged again, recorded ON the
        // authorisation (#891). Nothing added later can stand in for it.
        ...(input.storeMandate ? { setupFutureUsage: "off_session" as const } : {}),
      });
    });
    return {
      kind: "client_secret",
      clientSecret: intent.clientSecret,
      providerRef: intent.id,
      status: intent.status,
    };
  },

  async resume(providerRef: string): Promise<{ clientSecret?: string; status: string }> {
    const intent = await answered("resume", () => retrievePaymentIntent(providerRef));
    return { clientSecret: intent.clientSecret, status: intent.status };
  },

  async cancel(providerRef: string): Promise<void> {
    try {
      await cancelPaymentIntent(providerRef);
    } catch (error) {
      // Stripe refuses to cancel an intent it has already cancelled: a cancel
      // that went through, then a ledger write that did not, leaves exactly
      // that, and refusing again would leave the order unpayable by card. Its
      // own word decides: cancelled is the outcome asked for, anything else
      // (the payment is being taken) is the refusal it was.
      const intent = await retrievePaymentIntent(providerRef);
      if (intent.status === "canceled") return;
      throw error;
    }
  },

  async refund(input: PaymentRefundInput): Promise<RefundReference> {
    const ref = await refundPaymentIntent(
      input.providerRef,
      input.amountMinor,
      input.idempotencyKey,
    );
    return { kind: "gateway", ref };
  },

  publicConfig() {
    return { provider: "stripe", publishableKey: getPublishableKey() };
  },

  // --- mandates (M48 T48.4a) -------------------------------------------------

  supportsMandates: true,

  /**
   * Take the mandate from the flow the customer just completed.
   *
   * Read BACK from the intent rather than accepted from the browser (AC1): the
   * card was entered on Stripe's side, so the token and the display hint are
   * both Stripe's own answers. A client-supplied token would be a client
   * choosing what we may charge.
   *
   * 🔴 A PAYMENT yields a mandate only when it was created with
   * `setup_future_usage` (#891). Stripe records the agreement to be charged
   * off-session on the authorisation itself, and `chargeOffSession` claims its
   * exemption under it — so taking the payment method off an ordinary one-off
   * intent produces a token that is real, looks right on the account screen and
   * answers `authentication_required` on every renewal. `null` is the answer,
   * because "this purchase stored no card" is the ordinary case on the
   * settlement path, not a failure.
   *
   * A SETUP intent needs no such check: storing the card is the only thing it
   * was ever for.
   */
  async authoriseMandate(input: MandateAuthorisationInput): Promise<AuthorisedMandate | null> {
    if (input.source === "setup") {
      const stored = await retrievePaymentMethodFromSetupIntent(input.providerRef);
      return {
        providerToken: stored.id,
        ...(stored.brand ? { displayBrand: stored.brand } : {}),
        ...(stored.last4 ? { displayLast4: stored.last4 } : {}),
        status: stored.status,
      };
    }
    const method = await retrievePaymentMethodFromIntent(input.providerRef);
    if (method.setupFutureUsage === null) return null;
    return {
      providerToken: method.id,
      ...(method.brand ? { displayBrand: method.brand } : {}),
      ...(method.last4 ? { displayLast4: method.last4 } : {}),
      status: method.status,
    };
  },

  /** A bare, customer-present flow to store a card — no money moves (#891). */
  async startMandateSetup(input: {
    reference: string;
    metadata?: Record<string, string>;
    idempotencyKey?: string;
  }) {
    const intent = await answered("setup", () =>
      createSetupIntent({
        ...(input.metadata ? { metadata: input.metadata } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      }),
    );
    return { providerRef: intent.id, clientSecret: intent.clientSecret, status: intent.status };
  },

  /**
   * Charge it off-session, and classify what came back (AC4).
   *
   * The three-way split on Stripe's own answer is the whole value of this
   * method: `requires_action` means the bank wants the customer, which is not a
   * failure to back off from; a hard decline code means retrying is pointless
   * and sometimes charged for; everything else is worth another go later.
   */
  async chargeMandate(input: MandateChargeInput): Promise<MandateChargeOutcome> {
    const result = await chargeOffSession({
      paymentMethodId: input.providerToken,
      amountCents: input.amountMinor,
      currency: input.currencyCode,
      idempotencyKey: input.idempotencyKey,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });

    if (result.status === "succeeded" || result.status === "processing") {
      return { kind: "succeeded", providerRef: result.id, status: result.status };
    }
    if (result.status === "requires_action" || result.errorCode === "authentication_required") {
      return {
        kind: "authentication_required",
        providerRef: result.id,
        ...(result.clientSecret ? { clientSecret: result.clientSecret } : {}),
        status: result.status,
      };
    }
    const reason = result.declineCode ?? result.errorCode ?? result.status;
    // Unknown codes fall to SOFT, for the reason above the list: the cost of
    // being wrong that way is a retry, and the other way is a lost customer.
    const kind = HARD_DECLINE_CODES.has(reason) ? "hard_decline" : "soft_decline";
    return { kind, providerRef: result.id, reason, status: result.status };
  },

  async revokeMandate(providerToken: string): Promise<void> {
    // Detached at Stripe, not merely forgotten here (AC7). A token we deleted
    // our copy of is still a live authorisation to charge somebody.
    await detachPaymentMethod(providerToken);
  },
};
