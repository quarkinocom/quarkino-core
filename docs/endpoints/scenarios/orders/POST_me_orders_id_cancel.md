---
id: POST /me/orders/{id}/cancel
auth: user
feature: "—"
test: test/endpoint/orders/cancel.test.ts
dependsOn:
  - GET /me/orders/{id}
settings: []
i18n: per-locale
notes: "🔴 Every refusal re-reads the row: a 409 is not evidence that nothing happened. Message defect: #873."
---

# POST /me/orders/{id}/cancel — scenarios

- **Auth:** user · **Test:** `test/endpoint/orders/cancel.test.ts`
- **Bundle AC 1:** a cancellable state succeeds and round-trips an `OrderEvent`; a shipped or
  delivered order is refused with the documented error and no state change.

## "Cancellable" is not a set any more

Since M29 T29.13 there is no `CANCELLABLE` list. Whether an order can still be cancelled is the
workflow's answer: a transition out of the order's current state, marked `allowCustomer`, whose
target state has category `CANCELLED`. The seed provides two — `cancel_unpaid` from
`pending_payment` and `cancel_paid` from `paid` — and they are genuinely different transitions, with
different guards and different effects, not one case with a flag moved. S1 and S3 are therefore two
happy paths rather than one repeated.

That also means an owner who adds `awaiting_pickup` decides for themselves whether it is cancellable,
with no code change. It is the reason none of the scenarios below name a status constant.

## 🔴 A 409 is not evidence that nothing happened

The executor runs guards before its transaction, but pre-effects — the Stripe refund — also run
before it, outside any rollback. A refusal that had already refunded, or had moved the state and then
failed, answers 409 exactly the same way a clean refusal does.

So **every** refusal scenario here re-reads the order row, counts the `cancelled` events, and checks
the refund mock. That is what AC 1's "no state change" actually asks for, and a status assertion
cannot supply it.

## Two layers refuse a missing confirmation, and they answer differently

| Body                 | Refused by                                      | Status                                     |
| -------------------- | ----------------------------------------------- | ------------------------------------------ |
| `{}`                 | `orderCancelBodySchema` — `confirm` is required | 400 `REQUEST_VALIDATION`, naming `confirm` |
| `{ confirm: false }` | `guard.customer_confirmed` in the workflow      | 422 `VALIDATION_FAILED`                    |

Both are correct and they are not interchangeable. The 422 is worth noting for a second reason: the
route's `response` map declares 200/400/401/404/409 and no 422, so the generated OpenAPI does not
mention a status this endpoint returns. That is not local to this route — 425 of the 672 endpoints
with an input schema document no 400 either. Filed as #876.

## 🔴 The refusal message is wrong for three of the four states that get it

`cancelMyOrder` derives its refusal from "no customer transition reaches a `CANCELLED` state" and
renders every such case as `order.already_dispatched`:

> This order has already been dispatched and can no longer be cancelled — please use the returns flow.

Measured across the states:

| State               | Message true?                                                  |
| ------------------- | -------------------------------------------------------------- |
| `handed_to_courier` | yes                                                            |
| `delivered`         | yes                                                            |
| `cancelled`         | **no** — nothing was dispatched and there is nothing to return |
| `refunded`          | **no**                                                         |

A customer who double-clicks Cancel is told their cancelled order is on its way to them. Filed as
**#873**; not fixed here because the repair needs new keys in `src/i18n/messages/{en,fa}/*`, which a
lane session may not touch. S8 asserts the current message with a failure string telling whoever
fixes it to invert the assertion.

The data underneath is correct throughout: the double cancel is idempotent, one `cancelled` event,
which S8 also asserts. The defect is the sentence, and only the sentence.

## What the lenses produced

- **The customer lens** argued a second cancel should be a 200, since the customer is asking for a
  state the order is already in. A reasonable reading, and it is a product decision rather than a
  bug — carried into #873 as an option rather than asserted here.
- **The finance lens** asked whether a refund can be issued twice by two concurrent cancels. Not
  reachable through this endpoint: the second call finds the order in `cancelled` with no customer
  transition out, and `pre.refund_payment` is not reached. Dismissed, recorded because it is the
  first thing to re-check if the refusal is ever loosened.

| #   | Given / When                                         | Then                                                                                                             | Class                |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------- |
| S1  | an unpaid order, `confirm: true`                     | 200; the row is `cancelled` with `cancelledAt` set; no refund attempted                                          | happy + round-trip   |
| S2  | 🔴 the same cancellation                             | exactly **one** `OrderEvent` of type `cancelled` — asserted over the rows (AC 1)                                 | round-trip           |
| S3  | a **paid**, pre-dispatch order with a payment intent | 200; refunded exactly once; the row is `cancelled` — a different transition                                      | happy                |
| S4  | 🔴 `{ confirm: false }`                              | 422 `VALIDATION_FAILED`; state unmoved; no `cancelled` event                                                     | validation           |
| S5  | `{}`, then `{ confirm: true, force: true }`          | 400 naming `confirm`, then 400 naming `force`; the order is untouched by both                                    | validation           |
| S6  | 🔴 an order in `handed_to_courier`                   | 409; state unmoved; no event; **no refund** (AC 1)                                                               | conflict             |
| S7  | an order in `delivered`                              | 409, and it stays `delivered`                                                                                    | conflict             |
| S8  | 🔴 cancelling an already-cancelled order             | 409 claiming **dispatch** (#873) — and still exactly one `cancelled` event                                       | conflict             |
| S9  | another customer's order, and an unknown id          | 404 both, byte-identical; the foreign order is not cancelled                                                     | ownership + notfound |
| S10 | this customer's own `draft`                          | 404, and the draft stays a draft                                                                                 | ownership            |
| S11 | no cookie, then a garbage token                      | 401 both; the order is unmoved                                                                                   | unauth               |
| S12 | a cancellation carrying a reason                     | the reason is readable on the order or its events, not merely accepted                                           | round-trip           |
| S13 | the order read after the customer's cancel; in `fa`  | `cancellation` `{by: customer, reasonKey: customer_request}` and its sentence, translated (`cancel.test.ts` S11) | round-trip           |

**Not applicable:** `forbidden` (no capability to lack), `list`, `feature-gate` (not gated),
`ratelimit` (the `authenticated-write` tier default, no bespoke ceiling), `pii` (the response is the
customer's own order, covered by `GET /me/orders/{id}` S7–S8 on the identical projection).

## Money part-arrived, or a receipt waiting — #9 (F-104)

The customer's cancel and the 48-hour sweep take the same `cancel_unpaid` edge, which refunds
nothing, and its guard refused only `PAID`. It now also refuses `PARTIALLY_PAID`
(`order.cancel_deposit_held`) and an order with a receipt waiting for an operator
(`order.cancel_receipt_waiting`), so both go the way that refunds or decides the receipt first. Held
for the sweep in `test/integration/coupon-redemption-lifecycle.test.ts`.
