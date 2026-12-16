---
kind: module
action: required
---

A card that Stripe declines no longer closes the payment it was tried for. One thing is asked of an
instance that takes payments through Stripe.

- **After upgrading, subscribe the Stripe webhook endpoint to `payment_intent.canceled`**, beside
  `payment_intent.succeeded`, `payment_intent.payment_failed` and `charge.refunded` (Stripe
  dashboard, Developers, Webhooks, the endpoint, "Select events"). It is now the event that closes a
  payment nobody paid. An endpoint that is not subscribed to it loses nothing: such a payment stays
  `PENDING` in the transactions list instead of becoming `CANCELLED`, and its order stays payable.
- **What changed.** A PaymentIntent survives a declined card, and the payer pays it with another
  one. `payment_intent.payment_failed` used to mark the payment `FAILED`, which is final, so the
  `payment_intent.succeeded` that followed for the same intent settled nothing: the card was charged
  and the order stayed unpaid, or the wallet was not credited. Now a decline is written to the log
  and to the order's history (`payment_failed`, as before) and the payment stays `PENDING`; the
  confirmation settles it; Stripe's own cancellation closes it (`CANCELLED`) and releases the order
  for a new payment.
- **Payments already closed by a decline** are not reopened by the upgrade. Find the ones Stripe
  went on to collect:

  ```sql
  SELECT id, tracking_code, provider_ref, amount_minor, currency_code, related_type, related_id,
         failed_at
    FROM payment_transactions
   WHERE provider_key = 'stripe' AND status = 'FAILED'
   ORDER BY failed_at DESC;
  ```

  For each `provider_ref`, look the PaymentIntent up at Stripe. One that is `succeeded` there was
  paid: resend its `payment_intent.succeeded` event from the dashboard, and the payment is confirmed
  from then on (a gateway's confirmation for the right amount settles a payment that was closed, see
  the note `late-and-unapplied-payments`).

For a module author: a payable kind may declare `onDeclined(id, decline, context)`, called when a
gateway refuses one try and the attempt is still open. It is optional; `onClosed` is not called for
a decline any more, only for an attempt that ended.
