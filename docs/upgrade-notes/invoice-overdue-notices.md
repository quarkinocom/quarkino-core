---
kind: migration
action: none
---

The buyer of an invoice on payment terms is told once that it is overdue, within the hour after its due date. No release before
sent `invoice.overdue`, though it could be routed. `20270301090300_invoice_overdue_notices` marks every invoice that fell due
before the upgrade as told, so the upgrade writes to nobody. An operator who wants no such message switches the event
`invoice.overdue` off. The release before starts and serves on the upgraded database, and sends none.
