---
kind: migration
action: none
---

`account.welcome`, `auth.new_device` and `invoice.overdue` may be routed to a text, for an account or an invoice that has
a phone and no email. Every one is off until an operator turns it on. `20270301090100_account_and_invoice_texts` sets their
form to `pattern`, unless an operator has chosen one: on a gateway that sends approved patterns they need one bound, as the order's texts do. The release before
starts and serves on the upgraded database; it does not hold `auth.new_device` to one text a day, so switch that route off
before going back.

The text of `account.phone_change_confirm` no longer says "new": it goes to the number an account already has as well. A
template nobody edited gets the new words with the reference data; one an operator edited keeps theirs. A gateway that sends
approved patterns sends the pattern bound to it, which this does not touch.
