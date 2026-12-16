---
kind: migration
action: required
---

The migration `20261012114143_payments__transaction_method_and_ops_flag` adds two nullable columns
to `payment_transactions`: `method_key` (the payment method the payer chose) and `ops_flag` (a
message key for something a person must look at: `payments.amount_mismatch`,
`payments.kind_undeclared`). No row is rewritten and nothing is back-filled; a payment started
before the upgrade has neither. Nothing is asked of an operator for it.

One thing is asked, of an instance that has custom roles, and it is about the capability
`payments:review` that the same release adds (note `payable-kinds`). No migration grants it.

- **The system roles receive it by the upgrade.** `fulfillment`, `super_admin` and `developer`, the
  system roles that hold `orders.create`, take it from the reference data the upgrade synchronises,
  as they take every other grant.
- **A custom role receives nothing by the upgrade.** Its grants are the operator's, and no upgrade
  writes them.
- **After upgrading, grant `payments:review` to the custom roles whose holders confirm or refuse
  payments that are not an order's**: a wallet top-up paid by a bank transfer, or a payment for a
  record a module of the project declares payable. Do it in the role editor (Roles, the role, its
  capabilities), or with `PUT /admin/roles/{id}/capabilities`, sending the role's whole list with
  `payments:review` added. Until then a holder of such a role is answered `403` on confirming or
  refusing one of those payments.
- **A custom role whose holders only confirm or refuse an order's payment loses nothing** and needs
  no change: an order's payment still needs only `orders.create` (granted by `orders:manage` and
  `orders:author`), exactly as before.
