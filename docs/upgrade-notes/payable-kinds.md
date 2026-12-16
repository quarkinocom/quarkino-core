---
kind: module
action: required
---

A payment can be for any module's record, not only an order or a wallet top-up, and every
confirmation is now compared with the amount the payment was opened for. One thing is asked of an
instance whose gateway calls the generic payment webhook; the rest is what changed.

- **Before upgrading, a gateway integration that posts to `/webhooks/payment/{providerKey}` sends the
  amount.** A confirmation's body is `{ providerRef, status, amountMinor, currencyCode }`, the
  amount in minor units and the currency as its three-letter code. A confirmation without them, or
  naming another amount or currency than the payment was started for, is answered `202` as before
  and settles nothing: the payment keeps its status, is flagged `payments.amount_mismatch`, and the
  operators are told once. Until this release a signed `{ providerRef, status: "confirmed" }` settled
  the payment whatever it was for. `failed` and `cancelled` need no amount. Stripe and ZarinPal are
  not affected: the first reports its amount in its own event and the second is verified for the
  payment's amount.
- **A wallet top-up paid offline is credited when an operator confirms it.** Until this release the
  confirmation moved the payment to `CONFIRMED` and left the wallet as it was. The upgrade credits
  nothing after the fact, and there is no repair script. After upgrading, find the top-ups that were
  confirmed and never credited:

  ```sql
  SELECT t.id AS transaction_id, t.tracking_code, t.amount_minor, t.currency_code,
         t.confirmed_at, d.id AS deposit_id, d.wallet_id
    FROM payment_transactions t
    JOIN wallet_deposits d ON d.id = t.related_id
   WHERE t.related_type = 'wallet_deposit'
     AND t.status = 'CONFIRMED'
     AND d.status = 'PENDING'
   ORDER BY t.confirmed_at;
  ```

  For each row, check the bank statement, then credit the wallet by hand for the amount with an
  adjustment (`POST /admin/wallets/{id}/adjust`, giving the tracking code as the reason). An
  instance that never confirmed a top-up's receipt gets no rows.

- **`payments:review` is a new capability.** It confirms and refuses, at
  `/admin/payments/transactions`, every payment that is not an order's; an order's is still
  confirmed by a holder of `orders.create`, and each is refused the other's with a `403`. The system
  roles `developer`, `super_admin` and `fulfillment` hold it from the upgrade's own synchronisation
  of the reference data. A custom role is not changed by the upgrade: the note
  `payments-review-capability` says which custom roles an operator grants it to, and how.
- **Refusing a payment that is not an order's needs a reason**, 1 to 300 characters, because the
  payer is told it; without one the answer is `422`. Refusing an order's payment is unchanged: the
  reason stays optional.
- **The transactions desk is served without a shop.** `/admin/payments/transactions` (list, confirm,
  reject) is registered by `payments`, with a new `GET .../{id}/receipt` that streams a private
  receipt to the operator who may review that payment. So is `/webhooks/stripe`, which was the
  shop's: an instance with `wallet,payments` and no `commerce` takes Stripe's confirmations. The
  URLs, the bodies and the answers are the ones they were. This replaces what the note
  `payments-is-a-module` says of both.
- **A feature `payments`, off by default,** switches on the payer's own routes, which are
  `experimental` (a release may change them with a note): `GET
/payments/methods`, `POST /me/payments` (a record and a method, never an amount),
  `GET /me/payments`, `GET /me/payments/{id}`, `POST /me/payments/{id}/receipt/upload`,
  `POST /me/payments/{id}/receipt`, `POST /me/payments/{id}/cancel` and
  `GET /payments/return/{providerKey}`. Nothing that existed before is behind it: the checkout, the
  wallet's top-up, the webhooks, the payment methods and the desk answer whatever it says. `payments`
  is now a reserved word for a short link's key.
- **Four notification events** are added, each sent once per payment: `payments.confirmed` and
  `payments.rejected` to the payer, `payments.receipt_submitted` and `payments.amount_mismatch` to
  the operators. An order's payer and a wallet's are told that the money arrived by the notices they
  already had, and not a second time.

For a module author. A module makes a record of its own payable by declaring a payable kind
(`definePayableKind`, the strategy slot `payments.payable.kind`) and takes payments for it through
`paymentsApi`; both are exported from `src/modules/payments/public/`, are `experimental` since
2.0.0, and are described in `docs/payments.md`. The decoratable call `payments.settle.order`, added
during this release's development and never released, is gone: an order is the shop's payable kind.
What is left of it is `payments.gateway.unrecorded`, for a gateway's event that names no payment in
the ledger. The model `WebhookEvent` (table `webhook_events`, unchanged) is the `payments` module's.
