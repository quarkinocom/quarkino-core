---
id: POST /checkout/{orderId}/offline-payment
auth: public
feature: checkout
test: test/endpoint/checkout/offline.test.ts
dependsOn:
  - POST /checkout/
  - GET /checkout/payment-methods
settings: []
i18n: n/a
notes: "Opens a manual attempt; no gateway is called and no money moves. Since #862 a guest order carries the hash of the cart token it was placed from, and a stranger is refused with a 404."
perf:
  notBenchable: "starts an offline payment on one order: every request changes the payment state the next one reads, so no two requests measure the same operation"
---

# POST /checkout/{orderId}/offline-payment — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `checkout`
- **Test:** `test/endpoint/checkout/offline.test.ts`

## Nothing here moves money, and that is the design

An offline attempt is a **record that a customer intends to pay by bank transfer**. No gateway is
called. The customer gets a tracking code and instructions, pays out of band, and then claims it —
one document over. Settlement is an operator's act, later.

Understanding that is what makes the next section a defect rather than an annoyance: this endpoint
and its receipt are the two rungs of a ladder that ends in an operator marking an order paid.

## A stranger can no longer open an attempt on another guest's order — #862

`loadPayableOrder`, which this and the receipt both go through, used to document the policy:

> A user order requires its owner; a guest order is authorised by its id alone.

So `order.userId && …` never fired for a guest order, and a caller with **no cookie at all** opened a
`PENDING` attempt against somebody else's order. On its own that was mostly noise — an attempt is not
a payment. It mattered because it is the first rung of the ladder the receipt endpoint ends.

The rule now lives in `order-access.ts` and both services call it, which is the structural half of the
fix: the duplication is how the receipt endpoint came to sit behind a policy written for reading an
order. S5 is inverted; **S5b** is the sharper one — a stranger with a cart of their own holds a VALID
cart token that is simply not this order's.

## Idempotent by order, and the count is the proof

Starting twice returns the **same** attempt (`order-offline:<orderId>`) rather than opening a second.
Both calls answer 201 with a tracking code, so S2 compares the transaction ids and counts the rows —
a customer who reloads the instructions page must not accumulate attempts an operator has to
reconcile.

## An unknown method is a 404, not a 422

A method key the shop does not have, or one that is not offline, is refused before anything is
written. The customer chose it from `GET /checkout/payment-methods`, so a key that does not resolve
means the list and this endpoint disagree — which is worth a 404 rather than a validation error about
a field the customer never typed.

| #   | Given / When                                            | Then                                                                    | Class              |
| --- | ------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------ |
| S1  | a guest order and an enabled offline method             | 201; PENDING with a tracking code; the order points back at the attempt | happy + round-trip |
| S2  | a second input — starting twice                         | the **same** attempt id both times; one transaction row                 | conflict           |
| S3  | a payment method key the shop does not have             | 404; nothing opened                                                     | notfound           |
| S4  | an unknown order id                                     | 404; nothing opened                                                     | notfound           |
| S5  | a stranger with **no cookie**, on a guest order         | 404; nothing opened                                                     | ownership          |
| S5b | a stranger holding somebody ELSE's cart token           | 404; nothing opened                                                     | ownership          |
| S6  | 🔴 the control — the same stranger on a signed-in order | 404; no transaction for that order                                      | ownership          |

**Not applicable:** `unauth` (public by design), `forbidden` in the capability sense (the admin's
confirm/reject is a different surface, held by `test/integration/payments-offline.test.ts`), `list`,
`locale` (the instructions are shop-authored text, returned as authored), `pii` (no user object;
the private-cache header is asserted on the receipt), `feature-gate` (the `checkout` prefix, asserted
once on `POST /checkout/`), `ratelimit` (the `public-unauthenticated` tier).

`validation` is thin here on purpose: the body is one required string and the interesting refusals
are about what that string names, which is `notfound` (S3).

## A refused transfer, and a second method — #9 (F-105)

Held in `test/integration/payments-offline.test.ts`. The attempt was keyed `order-offline:<id>`: a
transfer an operator refused answered `payments.attempt_closed` for ever, and a second transfer
method was handed the first one's row. It is keyed by the method and how many of its attempts on
the order ended without money: a double click while one is open returns it, a refused transfer can
be sent again, and each method is an attempt of its own. A receipt is still filed against the
latest offline attempt.

## A transfer for the balance of an order that was paid (#79)

| #   | Given / When                                                                 | Then                                                                          | Class |
| --- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----- |
| B1  | 🔴 an order paid by card, owing 250; then, that transfer confirmed, owing 40 | 201 each time, an attempt of its own for the balance, not the confirmed one's | happy |

An open transfer with no receipt, for another amount than is owed now, is closed and replaced; one with a
receipt is the operator's to decide. Tested in `test/integration/order-balance-online.test.ts`.
