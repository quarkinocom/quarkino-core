---
kind: module
action: none
---

New orders are numbered with eight random digits (`48213907`), with no prefix and no year. An instance that upgrades
gets this too, from its first order after the upgrade. Orders it has keep their numbers, and so do their invoices; both
forms are found by the guest's lookup and the operator's search.

To keep the form before (`ORD-2026-000123-K4QF2`), set `order_number_format` to `sequence` in the settings, group
`commerce`, after the upgrade. The count goes on from the orders that carry the same prefix. `order_number_prefix` is
read in that form alone.

Look at what reads the number outside the instance before upgrading: an accounting import that cuts it into prefix, year
and count, or that sorts by it, needs the date instead.
