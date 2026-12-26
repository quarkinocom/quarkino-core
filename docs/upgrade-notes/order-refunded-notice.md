---
kind: migration
action: none
---

The order workflow's `refund` move now announces `order.refunded`. An instance whose move had no
notice is given it; one whose move an operator gave a notice keeps its own. Nothing is sent yet:
every route of `order.refunded`, and of `order.placed`, which a new order announces, is off until an
operator turns one on.

A return's notices (`claim.raised`, `claim.received`, `claim.finalised`, `claim.rejected`) and
`timeline.node_confirmed` may be routed to a text, off until an operator turns it on. On a gateway that
sends approved patterns they need a pattern bound, as the order's texts do.
