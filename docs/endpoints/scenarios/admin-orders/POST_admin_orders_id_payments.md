---
id: POST /admin/orders/{id}/payments
auth: admin
feature: "—"
test: test/endpoint/admin/order-payments-desk.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "🔴 `paidCents` is proved DERIVED BY THIS ENDPOINT, not merely by the recompute function — the whole existing M39 file stays green under the sabotage that breaks it. 400 on a missing amount and a missing method, declared since #994."
---

# POST /admin/orders/{id}/payments — money that arrived somewhere else

- **Tier:** 1 · **Auth:** admin (`order_desk.payments.create`)
- **Test:** `test/endpoint/admin/order-payments-desk.test.ts`
- **Also covered by:** `test/integration/order-payments.test.ts` — six scenarios, listed below

Bank transfer, cash, a card machine. For a relationship sale it is most of the revenue, and it is the
one endpoint on this admin where an operator's word alone moves an order to paid.

## What is already tested, and is deliberately not tested again

| Property                                        | Existing scenario                                                                                                                |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| settles through the transition a webhook drives | `AC1 — a recorded payment settles through the same transition…` — also pins the `paid` event, `stateKey` and the transaction row |
| idempotent by key                               | `AC2 — the same record submitted twice settles once` — pins 201, the same `transactionId`, and a count of **one**                |
| refuses more than is owed                       | `AC3 — more than is owed is refused` — and no transaction written                                                                |
| the desk role does not hold this capability     | `AC6/AC9 — it needs its own capability…` — against a role built with `order_desk:manage`                                         |
| the audit names the operator                    | `AC5 — the audit row names the operator, the amount, the method and the date`                                                    |
| no card data is accepted or stored              | `AC10 — no card data is accepted, transmitted or stored on any path here`                                                        |

The first draft of this bundle re-asserted five of those. One of them — idempotency — was written as
`expect([200, 201, 409]).toContain(status)`: three answers pretending to be one, against an existing
test that pins the exact one. A weaker second test of a rule is worse than none, because it is the one
that stays green when the rule moves.

## 🔴 `paidCents` is derived BY THIS ENDPOINT — and nothing else was checking that

This is the finding of the bundle, and it is a coverage gap rather than a defect: the code is correct.

The existing `AC2/AC10 — paidCents is DERIVED` writes a wrong number into the column and then calls
`recomputePaidCents(orderId)` **directly**, asserting it returns the right one. That proves the
derivation function. It does not prove this endpoint calls it.

Sabotage settles it. Replace the endpoint's `recomputePaidCents` call with
`existing.paidCents + input.amountCents` and a direct write — a handler that increments the column
instead of deriving it — and:

| Suite                                     | Result under the sabotage |
| ----------------------------------------- | ------------------------- |
| `test/integration/order-payments.test.ts` | **23 passed, 0 failed**   |
| this scenario                             | red                       |

The reconciliation test stays green too, because it also calls `reconcilePaidCents()` directly and
manufactures its own drift. So a column that silently drifts on every path that is not this one would
have shipped with the whole M39 payment suite green.

The shape is worth naming: **a test that calls the function proves the function, not the caller.** The
derivation and the endpoint that must use it are two facts, and only one of them was asserted.

The direction of the lie is load-bearing, and the first draft of this scenario got it wrong. `owed` is
computed from this very column, so an **upward** lie makes the order look over-paid and the next
payment is refused **422** before anything recomputes — the scenario passes its own status assertion
and never reaches the figure under test. Written **downward**, the endpoint accepts the payment, and
what it writes is the answer: 50000 if derived from the two transactions, 10000 if incremented.

## The 400s it refuses with, declared since #994

A body with no `amountCents` and a body with no `method` are each refused **400 `REQUEST_VALIDATION`**;
the route declares 201, 401, 403, 404, 409 and 422. Removing `required` from
`orderPaymentRecordBodySchema` turns the scenario red.

The card-data case belongs to the same closed schema and is already asserted, including that nothing
reached storage — so it is referenced rather than repeated.

## The 401s, which did not exist anywhere

The existing file has **no 401 in it at all**, across four endpoints that mint bearer credentials and
move money. S3 is that floor for this endpoint; the other three documents carry theirs.

| #   | Given / When                                          | Then                                                                       | Class              |
| --- | ----------------------------------------------------- | -------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 no amount; no method                               | **400** ×2 — declared since #994; nothing written                          | validation         |
| S2  | 🔴 `paidCents` rewritten downward, then a payment     | 50000 — the sum of the transactions                                        | round-trip         |
| S3  | an unknown order; no cookie; a garbage token          | 404; 401; 401; nothing written                                             | notfound + unauth  |
| S4  | 🔴 two equal instalments sent without a key           | 201 ×2; two rows; `paidCents` is their sum                                 | happy + round-trip |
| S5  | 🔴 a key already spent on another order               | **409** `order_payment.key_reused`; nothing written                        | conflict           |
| S6  | 🔴 the move to paid fails; the same key is sent again | the replay drives the move: `PAID`, `paid`; one row                        | round-trip         |
| S7  | 🔴 a draft; a delivered, cancelled, refunded order    | **409** `order_payment.order_draft` / `order_ended`; nothing written       | conflict           |
| S8  | 🔴 `effectiveAt` tomorrow; 31 days ago                | **422** `effective_at_future` / `effective_at_too_old`; 29 days ago is 201 | validation         |
| S9  | 🔴 a closed order                                     | **409** `order_payment.order_closed`; nothing written                      | conflict           |

S4–S9 live in `test/integration/order-payments.test.ts`, beside the M39 scenarios they amend.

## What a recorded payment may be, and when — #9 (F-107, F-108, F-109, F-111, F-112)

- **A request with no key is a payment of its own (F-107).** The key used to default to order +
  amount + method, which is also what a second equal instalment looks like: two payments of 400 in
  cash were recorded as one and both answered 201. Only a key the client sends now says that two
  requests are one; a client that wants double-click safety sends one. A key spent on another order
  is refused 409 rather than answered with that order's row.
- **A replay finishes what the first request started (F-109).** The ledger row is committed before
  the move to paid, so a move that failed left the money recorded and the order unpaid, and the
  retry returned at the key without driving anything. The replay now drives the move (asking the
  operator's capability first) when the recorded money covers the order and it is not yet paid.
- **With no key as well (#255).** When nothing is owed any more and the order is still payable, a
  request naming the amount and the method of a payment recorded on it finishes the order and answers
  that payment's `transactionId`; it was 409 `checkout.order_not_payable`, a dead end. Another amount
  or method still is.
- **What the order is decides (F-108).** A draft has no move to paid and holds no stock; an order
  in a terminal state (delivered, cancelled, refunded) has no paid state to go to. Both took money
  that then had nowhere to go. They are refused before anything is written.
- **The date is bounded (F-111)** by the same `order_backdate_max_days` the desk's sale date reads:
  not in the future, not further back than the window.
- **A closed order takes no money (F-112).** It belongs to a settled period; reopen it first.

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
`forbidden` — asserted by the existing `AC6/AC9`, against the actor the separation exists to stop.

## Two at the same moment, with no key

What is owed was decided from a read, so two colleagues (or one double press) each found the whole
amount owed and both recorded it. The order is locked and asked again before the ledger row is
written.

| #   | Given / When                                                      | Then                                                                           | Class    |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------- |
| T1  | 🔴 the whole amount, twice, both past their checks before a write | one 201, one 409 `checkout.order_not_payable`; one row on the ledger           | conflict |
| T2  | 🔴 two part payments that together pass what is owed              | one 201, one 422 `order_desk.payment_exceeds_owed`; one row                    | conflict |
| T3  | two equal instalments that both fit                               | 201 twice, two rows, the order paid: with no key they are two payments (F-107) | happy    |
