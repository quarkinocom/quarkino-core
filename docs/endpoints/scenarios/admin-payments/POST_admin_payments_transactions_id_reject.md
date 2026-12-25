---
id: POST /admin/payments/transactions/{id}/reject
auth: admin
feature: "—"
test: test/endpoint/admin/payments.test.ts
dependsOn:
  - POST /admin/payments/transactions/{id}/confirm
settings: []
i18n: error messages only
notes: "A rejection is a DECLINE, not an abandonment — it releases the order so the customer can pay again (#734). It never touches an order that already has money against it. The released order's event names the operator who refused the receipt, and the audit row carries their reason (#987)."
perf:
  notBenchable: "a settle plus an order release"
---

# POST /admin/payments/transactions/{id}/reject — scenarios

- **Auth:** admin · **Permission:** by the payment's kind: `orders.create` for an order's,
  `payments:review` for every other (M81 T81.8)
- **Depends on:** `POST /admin/payments/transactions/{id}/confirm`
- **Test:** `test/endpoint/admin/payments.test.ts`

## 🔴 AC3, and where the assertion has to be made

> Rejecting a transaction fails the order's payment without cancelling an order that has already
> been paid by another tender.

The guard is one line in `releaseRelatedOrder`:

```ts
// Never touch an order that has money against it. `PARTIALLY_PAID` is
// deliberately not released either: a deposit has arrived, and the balance is
// owed on an order that is already payable — there is nothing to release.
if (!order || order.paymentStatus !== "PENDING") return;
```

The rejected **attempt** becomes `FAILED` either way, so reading the attempt proves nothing about
the criterion. The assertion is on the **order**: its payment status, and its event list unchanged.

Two receipts against one order, the first confirmed and the second rejected, is the fixture — which
is also the only way to reach the case at all, since a single receipt cannot both pay an order and be
rejected afterwards.

## 🔴 And PARTIALLY_PAID is the scenario that separates two plausible guards

A guard written `order.paymentStatus === "PAID"` passes the criterion's own wording and fails the
comment's. It would release an order with a deposit against it, clearing the payment reference on an
order the customer still owes a balance on. The scenario for a `PARTIALLY_PAID` order is what tells
the two implementations apart, and the shared sabotage reddens both.

## 🔴 A fixture that made two assertions vacuous at once

`releaseRelatedOrder` clears `paymentIntentId`. The first draft of these scenarios asserted "it
became null" on the release path and "it is still set" on the paid path — against an order that
**never had one**, because `createOrder` does not set it and neither does claiming a receipt. Both
assertions were about a field that was null throughout, and both passed.

The fixture now sets a payment intent when it creates the claim. The comment saying so is in the
fixture rather than in the scenarios, because that is where the next author will change it.

## 🔴 The actor is put on the EVENT by hand here, and by the workflow on the confirm — #987

Reject writes an `OrderEvent` directly: `releaseRelatedOrder` never drives a transition, because a
declined attempt does not move the order — it gives the order back. So the actor could not arrive
the way it does on the confirm, where `transitionOrder` writes it. It is passed explicitly and
stamped onto the event, because _who refused this customer's transfer_ is the question asked of a
rejection months later and the order's own history is where it is asked.

The audit row carries the **reason** as well. The transaction row keeps it in `bankRef`, where it
reads as a bank reference rather than as a refusal.

## Scenarios

| #   | Class  | Scenario                                                  | Expect                                                                            |
| --- | ------ | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1   | 200    | reject a claimed receipt on an unpaid order               | `FAILED`; the order stays `PENDING`, its intent cleared, a `payment_failed` event |
| 2   | 200 🔴 | **AC3** — reject a spare receipt on an order already paid | the order stays `PAID`, and its events are **unchanged**                          |
| 3   | 200 🔴 | the order is `PARTIALLY_PAID`                             | not released — a deposit is not nothing                                           |
| 4   | 200    | reject twice                                              | 200, and nothing further changes                                                  |
| 5   | 409    | a terminal attempt that is not `FAILED`                   | 409                                                                               |
| 6   | 404    | an unknown transaction                                    | 404                                                                               |
| 7   | 401    | no cookie                                                 | 401                                                                               |
| 8   | 200 🔴 | who refused it                                            | the `payment_failed` event names the **operator**; one audit row with the reason  |

## Which desk refuses which payment (M81 T81.8, AC8 and AC16)

The same per-payment decision as the confirm. Two things differ by kind:

- an order's refusal keeps the contract it had: the reason is optional, and the order is released;
- a refusal at the `payments:review` desk must say why (1 to 300 characters, 422 otherwise), because
  the payer is told the reason (`payments.rejected`). It is kept in the transaction's `reason`.

| #   | Class  | Scenario                                                | Expect                                                       | Test                                         |
| --- | ------ | ------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------- |
| 9   | 200 🔴 | AC8: `payments:review` refuses a receipt, with a reason | `FAILED`; the kind told it closed; the payer told the reason | `test/endpoint/payments/queue.test.ts`       |
| 10  | 422    | no reason, or one longer than 300 characters            | 422; nothing refused                                         | `test/endpoint/payments/queue.test.ts`       |
| 11  | 409    | a confirmed payment                                     | 409                                                          | `test/endpoint/payments/queue.test.ts`       |
| 12  | 403 🔴 | AC16: each desk on the other's payment, both directions | 403; both stay `CLAIMED`                                     | `test/endpoint/admin/payment-review.test.ts` |

## Whose it is (#222)

A payment of another organisation, or of none (a wallet's top-up) for an operator of one organisation, is 404
`payment.transaction_not_found`, as an id that never was is, and nothing is written. Tests:
`test/endpoint/admin/payment-review.test.ts` and `test/endpoint/_meta/other-organisation-walk.test.ts`.
