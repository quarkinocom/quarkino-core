---
kind: migration
action: none
---

The order workflow's `refund` move now announces `order.refunded`, unless an operator gave the move a
notice of its own. The code does it and the stored move does not name the event, so the release before
still starts on the upgraded database. A notice for `order.refunded` or `order.placed` that an operator
puts on a move by hand is one that release refuses: take it off before going back. Nothing is sent yet:
every route of `order.refunded`, and of `order.placed`, which a new order announces, is off until an
operator turns one on.

A return's notices (`claim.raised`, `claim.received`, `claim.finalised`, `claim.rejected`) and
`timeline.node_confirmed` may be routed to a text, off until an operator turns it on. On a gateway that
sends approved patterns they need a pattern bound, as the order's texts do.
