---
kind: module
action: required
---

A paid order that has been invoiced now refuses a line added or removed and a code released (409
`order_desk.edit_invoiced`). It was meant to before, and did not: the edit went through and the invoice kept the old
total. As shipped every paid order is invoiced by its payment. If the shop edits paid orders, move
`effect.issue_invoice` from `settle_payment` to `hand_to_courier` after upgrading, and give orders that are never handed
to a courier (collected in the shop, files only) a move that issues theirs: `docs/order-workflow.md`, "When the invoice
is issued". An order edited after it was invoiced, before this release, has an invoice for another total than its own:
compare the two and correct it with the accountant.

A customer can no longer open an invoice that has not been issued (409 `order.invoice_not_issued_yet`), so a paid order
from before stored invoices that nobody ever opened has none to show.
