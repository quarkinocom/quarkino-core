---
kind: module
action: none
---

A credit note issued for a return now reverses the invoice lines of the items that came back, with
the tax those lines carried. Until this release it credited the claim's amount across every line of
the invoice, so returning one item of a mixed order took back the order's average tax: an untaxed
service returned beside a taxed bag gave back part of the bag's VAT, and the note listed products
nobody returned.

- The refunded amount does not change: a claim refunds what it refunded before.
- The tax inside it, and the note's lines, are now those of the returned items. On an order whose
  lines were all taxed alike, the figures are the same as before.
- Each rate on the note gives back what its own lines carried.
- A refund that names no line (an order-level refund of an amount, a cancellation) is shared across
  the order in proportion, as it always was.

Credit notes already issued are not rewritten. If a return on a mixed-treatment order was credited
before this release, its note carries the averaged tax; whether that needs correcting on a VAT
return is your accountant's call.
