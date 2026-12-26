import { findPaymentTransactionByProviderRef } from "../../repositories/payments/payment-transaction.repository.js";
import {
  PAYMENTS_UNRECORDED_GATEWAY_EVENT,
  type HandleUnrecordedGatewayEvent,
  type UnrecordedGatewayEvent,
} from "../../modules/payments/public/points.js";
import { decorated } from "../decoration/registry.js";
import { logger } from "../../lib/logger.js";
import { recordDecline, recordDispute, settle } from "./payment-settlement.service.js";

/**
 * What a verified Stripe event does (M6 T6.6; the payments module's since M81
 * T81.8).
 *
 * It was the shop's while a payment was an order's: the handler found the
 * order and moved it. A payment is for a payable kind now, so the event is
 * settled against the attempt it names and the kind is told, whatever it is.
 * That is what confirms a top-up paid through Stripe in an instance with no
 * shop.
 *
 * Two things Stripe says name no attempt in the ledger: a payment whose
 * attempt was never recorded, and a refund made at Stripe. Those are asked of
 * `payments.gateway.unrecorded`, which the shop answers for its orders.
 */

export interface StripeEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

/** The `source` every settlement from this webhook carries, and the system actor's reason. */
export const STRIPE_WEBHOOK_SOURCE = "stripe-webhook";

const PROVIDER_KEY = "stripe";

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** A whole number of minor units, or nothing: Stripe's amounts are integers. */
function minor(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) ? v : null;
}

/** The module's own answer: nobody takes it. Said in the log, where an operator finds it. */
const nobodyTakesIt: HandleUnrecordedGatewayEvent = (event) => {
  logger.warn(
    { providerKey: event.providerKey, kind: event.kind, providerRef: event.providerRef },
    "gateway event names no payment attempt in the ledger, and no module took it",
  );
  return Promise.resolve(false);
};

function unrecorded(kind: UnrecordedGatewayEvent["kind"], object: Record<string, unknown>) {
  const raw = (object.metadata ?? {}) as Record<string, unknown>;
  const metadata: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") metadata[key] = value;
  }
  // A charge names its payment in `payment_intent`; an intent is the payment.
  const providerRef = str(kind === "refunded" ? object.payment_intent : object.id);
  return decorated(
    PAYMENTS_UNRECORDED_GATEWAY_EVENT,
    nobodyTakesIt,
  )({
    providerKey: PROVIDER_KEY,
    kind,
    providerRef,
    metadata,
    // `amount_received`, as for a recorded attempt: what arrived, not what was asked.
    // For a refund, `amount_refunded`: the charge's refunded total so far, so
    // whoever takes it can tell a part from the whole (#9: F-103).
    amountMinor:
      kind === "paid"
        ? minor(object.amount_received)
        : kind === "refunded"
          ? minor(object.amount_refunded)
          : null,
    currencyCode: kind === "failed" ? null : str(object.currency),
  });
}

async function onPaymentSucceeded(intent: Record<string, unknown>): Promise<void> {
  const intentId = str(intent.id);
  const transaction = intentId ? await findPaymentTransactionByProviderRef(intentId) : null;
  if (!transaction) {
    await unrecorded("paid", intent);
    return;
  }
  // 🔒 What Stripe says it RECEIVED, compared with what the attempt asked for
  // (D81.6). `amount_received` and not `amount`: the second is what was asked
  // of the card, and a partial capture receives less.
  await settle(transaction.id, "CONFIRMED", {
    by: { kind: "gateway" },
    amountMinor: minor(intent.amount_received),
    currencyCode: str(intent.currency),
    source: STRIPE_WEBHOOK_SOURCE,
  });
}

/**
 * A card was declined (`payment_intent.payment_failed`).
 *
 * 🔒 It is recorded and the attempt STAYS OPEN (review P1). A PaymentIntent
 * survives a failed charge: it returns to `requires_payment_method` and the
 * payer tries another card against the same intent, so the
 * `payment_intent.succeeded` that follows names this same attempt. Between
 * T81.8 and this fix the decline settled the attempt FAILED, which is
 * terminal, and that confirmation then moved nothing: the card was charged
 * and the order stayed unpaid, with no flag.
 */
async function onPaymentDeclined(intent: Record<string, unknown>): Promise<void> {
  const intentId = str(intent.id);
  const transaction = intentId ? await findPaymentTransactionByProviderRef(intentId) : null;
  if (!transaction) {
    await unrecorded("failed", intent);
    return;
  }
  const error = (intent.last_payment_error ?? {}) as Record<string, unknown>;
  await recordDecline(transaction.id, {
    source: STRIPE_WEBHOOK_SOURCE,
    // Stripe's code for the refusal (`card_declined`), never its message: the
    // message can quote the card.
    code: str(error.decline_code) ?? str(error.code),
  });
}

/**
 * Stripe cancelled the intent (`payment_intent.canceled`): by the merchant,
 * or by Stripe when it was abandoned. A cancelled intent can never be paid,
 * so THIS is what closes the attempt, and what it was for is released.
 */
async function onPaymentCanceled(intent: Record<string, unknown>): Promise<void> {
  const intentId = str(intent.id);
  const transaction = intentId ? await findPaymentTransactionByProviderRef(intentId) : null;
  if (!transaction) {
    // No attempt to close, and "failed" is not what happened to whatever the
    // shop finds by this reference: said in the log, and left.
    logger.warn(
      { providerKey: PROVIDER_KEY, providerRef: intentId },
      "a gateway cancelled a payment the ledger has no attempt for",
    );
    return;
  }
  await settle(transaction.id, "CANCELLED", { source: STRIPE_WEBHOOK_SOURCE });
}

/**
 * A payer disputed a charge with their bank (`charge.dispute.created`), or the
 * dispute ended (`charge.dispute.closed`) (#338). Stripe takes the disputed
 * amount from the shop's balance when it opens and gives it back when it is won
 * (https://docs.stripe.com/disputes/how-disputes-work); it is no refund, and
 * nothing here moves an order, a credit or a wallet: an operator is told.
 *
 * A dispute may open already `lost`, so the status decides and not the event
 * (https://docs.stripe.com/api/disputes/object).
 */
async function onDispute(dispute: Record<string, unknown>): Promise<void> {
  const intentId = str(dispute.payment_intent);
  const transaction = intentId ? await findPaymentTransactionByProviderRef(intentId) : null;
  if (!transaction) {
    logger.error(
      { providerKey: PROVIDER_KEY, providerRef: intentId, disputeId: str(dispute.id) },
      "a card payment the ledger has no attempt for was disputed: answer it at the gateway",
    );
    return;
  }
  const status = str(dispute.status);
  await recordDispute(transaction, {
    state:
      status === "lost"
        ? "lost"
        : status === "won" || status === "warning_closed" || status === "prevented"
          ? "over"
          : "open",
    amountMinor: minor(dispute.amount),
    currencyCode: str(dispute.currency),
    // Stripe's category (`fraudulent`), one of a fixed list: never the payer's words.
    category: str(dispute.reason),
    source: STRIPE_WEBHOOK_SOURCE,
  });
}

/**
 * Applies a verified Stripe event. Unknown event types are ignored
 * (acknowledged).
 *
 * ⚠️ This used to claim that "the order-state guards make every path idempotent
 * even without the processed-event table, so a replay is safe". Neither half was
 * true, and #882 is both halves: the guards were read in one statement and
 * acted on in another, so two concurrent deliveries passed them together. The
 * processed-event table is what decides between two deliveries of one EVENT,
 * which is why the controller CLAIMS it before calling this function; and the
 * settlement's own conditional write is what decides between this event and
 * another confirmation of the same ATTEMPT (a return, an operator).
 */
export async function handleStripeEvent(event: StripeEvent): Promise<void> {
  switch (event.type) {
    case "payment_intent.succeeded":
      await onPaymentSucceeded(event.data.object);
      break;
    case "payment_intent.payment_failed":
      await onPaymentDeclined(event.data.object);
      break;
    case "payment_intent.canceled":
      await onPaymentCanceled(event.data.object);
      break;
    case "charge.refunded":
      // A refund that happened AT STRIPE (from their dashboard)
      // is no attempt of this ledger's: what it reverses is told who owns it.
      await unrecorded("refunded", event.data.object);
      break;
    case "charge.dispute.created":
    case "charge.dispute.closed":
      await onDispute(event.data.object);
      break;
    default:
      break;
  }
}
