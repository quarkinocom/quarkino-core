import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * What the payments module tells people (M81 T81.8).
 *
 * A payer who sent a receipt hears what became of it, which nothing told them
 * before: approved, or refused with the reason the operator gave. The desk
 * hears that a receipt is waiting, that a confirmation arrived for an amount
 * that was not the attempt's, and that money arrived which nothing took
 * (review P2 to P4). Each is sent once per transaction
 * (deduped by its id), and carries the amount, the currency, the tracking code
 * and the kind of thing paid for: never a bank reference, never the receipt.
 */
export const paymentsEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "payments.confirmed",
    label: "Payment confirmed",
    description:
      "Tells the payer their payment was confirmed. Not sent for a kind that tells the payer " +
      "itself (an order's confirmation, a wallet's credit notice).",
    audience: { user: true },
    group: "money",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["formattedAmount", "amount", "currency", "trackingCode", "kind", "description"],
    defaults: {
      subject: "Your payment of {{formattedAmount}} was confirmed",
      body:
        "<p>We confirmed your payment of <strong>{{formattedAmount}}</strong> for " +
        "{{description}}.</p><p>Tracking code: {{trackingCode}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "payments.rejected",
    label: "Payment receipt refused",
    description:
      "Tells the payer the receipt they sent was refused, with the reason the operator gave.",
    audience: { user: true },
    group: "money",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: [
      "formattedAmount",
      "amount",
      "currency",
      "trackingCode",
      "kind",
      "description",
      "reason",
    ],
    defaults: {
      subject: "Your payment of {{formattedAmount}} could not be confirmed",
      body:
        "<p>We could not confirm your payment of <strong>{{formattedAmount}}</strong> for " +
        "{{description}}.</p><p>Reason: {{reason}}</p><p>Tracking code: {{trackingCode}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "payments.receipt_submitted",
    transactional: true,
    label: "A payment receipt is waiting for review (ops)",
    description:
      "A payer claimed an offline payment: a receipt or a bank reference is waiting for an " +
      "operator to confirm or refuse. Names the kind, the amount and the payer.",
    audience: { admin: true },
    group: "ops_platform",
    channels: ["EMAIL_SMTP"],
    variables: [
      "transactionId",
      "trackingCode",
      "kind",
      "formattedAmount",
      "amount",
      "currency",
      "payer",
    ],
    defaults: {
      subject: "A payment receipt is waiting: {{formattedAmount}} ({{kind}})",
      body:
        "<p><strong>{{payer}}</strong> sent a receipt for a payment of " +
        "<strong>{{formattedAmount}}</strong> ({{kind}}), tracking code {{trackingCode}}.</p>" +
        "<p>Confirm or refuse it in the payments queue.</p>",
    },
  }),
  defineNotificationEvent({
    key: "payments.amount_mismatch",
    transactional: true,
    label: "A payment confirmation did not match its amount (ops)",
    description:
      "A gateway, an operator's relay or a return confirmed a payment for an amount or a " +
      "currency that is not the attempt's. Nothing was settled: the attempt is still open and " +
      "marked, and what it paid for was told nothing.",
    audience: { admin: true },
    group: "ops_platform",
    channels: ["EMAIL_SMTP"],
    variables: [
      "transactionId",
      "trackingCode",
      "providerKey",
      "kind",
      "expectedAmountMinor",
      "expectedCurrency",
      "reportedAmountMinor",
      "reportedCurrency",
      "source",
    ],
    defaults: {
      subject: "A payment confirmation did not match its amount ({{trackingCode}})",
      body:
        "<p>{{source}} confirmed payment <strong>{{trackingCode}}</strong> " +
        "({{providerKey}}, {{kind}}) for {{reportedAmountMinor}} {{reportedCurrency}} in minor " +
        "units. The attempt asked for <strong>{{expectedAmountMinor}} {{expectedCurrency}}</strong>." +
        "</p><p>Nothing was settled. Check the gateway's record before confirming it by hand.</p>",
    },
  }),
  defineNotificationEvent({
    key: "payments.needs_review",
    transactional: true,
    label: "A payment arrived and was not applied (ops)",
    description:
      "Money arrived, or was reported as arrived, and what it was for did not take it: the " +
      "record was already paid by another payment, it can no longer be paid, the ledger refused " +
      "the credit, or the gateway's charge was already used for another payment. The payment is " +
      "marked with `flag`, and `reason` says which. Nothing was credited for it.",
    audience: { admin: true },
    group: "ops_platform",
    channels: ["EMAIL_SMTP"],
    variables: [
      "transactionId",
      "trackingCode",
      "providerKey",
      "kind",
      "amountMinor",
      "currency",
      "status",
      "flag",
      "reason",
      "source",
    ],
    defaults: {
      subject: "A payment arrived and was not applied ({{trackingCode}})",
      body:
        "<p>Payment <strong>{{trackingCode}}</strong> ({{providerKey}}, {{kind}}) for " +
        "{{amountMinor}} {{currency}} in minor units was reported by {{source}} and nothing was " +
        "credited for it.</p><p>{{reason}}</p><p>The payment is {{status}} and marked " +
        "<code>{{flag}}</code> in the payments queue. Check the gateway's record, then apply it " +
        "by hand or return the money.</p>",
    },
  }),
];
