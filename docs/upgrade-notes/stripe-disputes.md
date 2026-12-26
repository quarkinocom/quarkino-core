---
kind: module
action: required
---

A card payment its payer disputes is now marked and told to the operators. One thing is asked of an
instance that takes payments through Stripe.

- **After upgrading, subscribe the Stripe webhook endpoint to `charge.dispute.created` and
  `charge.dispute.closed`** (Stripe dashboard, Developers, Webhooks, the endpoint, "Select events"). An
  endpoint that is not subscribed to them is told of no dispute, as before.
- **What it does.** The payment, an order's or a wallet top-up's, carries `payments.disputed` in the
  transactions list, and the operators are notified: Stripe sets a deadline for the answer. A dispute
  that is lost becomes `payments.dispute_lost`; one that is won takes the mark off.
- **What it does not do.** It moves no order and takes no credit back from a wallet. That is an
  operator's decision.
