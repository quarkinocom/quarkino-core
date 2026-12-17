---
id: GET /me/orders/{id}
auth: user
feature: "—"
test: test/endpoint/orders/my-orders.test.ts
dependsOn:
  - GET /me/orders/
settings: []
i18n: n/a
notes: "🔴 The cross-user 404 and the unknown-id 404 are compared to each other, not each checked against 404."
---

# GET /me/orders/{id} — scenarios

- **Auth:** user · **Test:** `test/endpoint/orders/my-orders.test.ts`

## What can go wrong that a status code does not describe

**A 404 that is not the same 404.** A stranger's order id and an id that never existed must be
indistinguishable, or this endpoint tells an attacker which order ids are real. Two separate
`expect(404)` assertions pass against a system that answers "order not found" to one and "that order
is not yours" to the other — which is the oracle itself. So S2 compares the two responses body to
body. This is #229 AC 6's shape, and the tracker's own test applies it to the tracker; it belongs on
the read the tracker hangs off just as much.

## 🔴 The shared loader has two callers, and this bundle proved it

`loadMyOrder` is exported rather than kept private, and its comment gives the reason: _"two functions
that mean to agree about who may see an order are two functions that will eventually disagree."_

The sabotage pass removed the owner check from that loader. **One** scenario went red — this
endpoint's S2. The cross-user scenarios for cancel, withdraw and invoice all stayed green, each
defended by its own inline copy of the same condition. There are six copies across four services and
they are not all identical. Filed as #878; not a defect today, because all six agree.

Recorded here because the sabotage result reads like a weak test and is not one: the check really was
removed, and five endpoints really were still correct.

## `events` is gone, and the row still has them

M50 T50.8 removed `events` from the customer's projection and replaced it with
`GET /me/orders/{id}/tracker`, an allow-listed rendering that cannot carry an operator's words.
`customerOrderSchema` is built as `orderSchema` minus `events`, deliberately by subtraction, so a
field added to the order reaches the customer's shape and has to be removed on purpose.

S6 asserts the row **has** events before asserting the response does not. Against an order with no
events the assertion would be vacuous and would stay green through any regression.

## What the customer's order carries is an allow-list — F-065

`customerOrderSchema` was the operator's order minus `events`, so every field the operator's desk added
reached the buyer, and a guest looking an order up by number and address. The customer's order is now the
list written out in `src/models/order/customer-order.fields.ts`, read by both the schema and the mapper.
It no longer carries `closedByAdminId`, `createdByAdminId`, `priceLockedBy`, `referrerUserId`,
`manualDiscountReason` or `suppressionReason`, and a line no longer carries `reason` or `overrideReason`.
A field added to the order reaches the customer only by being named in that list. S6b asserts it on this read (`test/endpoint/orders/my-orders.test.ts`, "S6b 200 🔒 — no operator's id and no operator's written reason (F-065)").

## The asymmetry in the handover fields

`handedOverAt` is on the customer's shape and `handedOverTo` is not (D50.7). The recipient is
frequently a third party — a concierge, a neighbour — and their name is that person's data, not the
buyer's. The pair travels together on the admin shape because the recipient without the operator who
recorded them is half a chain of custody. S8 asserts the split by setting both and checking only one
comes back, plus the name's absence from the raw body.

| #   | Given / When                                                                                                    | Then                                                                           | Class     |
| --- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------- |
| S1  | an order in `pending_payment`, then one in `delivered`                                                          | 200 both times, with the lines and the money — two states, not one golden case | happy     |
| S2  | 🔴 another customer's id, and an id that never existed                                                          | 404 both, and the two responses are **byte-identical**                         | notfound  |
| S3  | an id that is not an identifier at all (`../../etc/passwd`)                                                     | refused as 404/400, never a 500                                                | notfound  |
| S4  | 🔴 this customer's own `draft` order                                                                            | 404 — `customerVisible` is a property of the state, not of the owner           | ownership |
| S5  | no cookie, then a garbage token                                                                                 | 401 both times                                                                 | unauth    |
| S6  | 🔴 an order whose row **has** `OrderEvent`s                                                                     | the response has no `events` property — the projection, not an empty table     | contract  |
| S6b | 🔴 an order carrying an operator's id and a written reason on each of the six columns and on a line (**F-065**) | 200; none of the six keys, and no `reason` or `overrideReason` on any line     | pii       |
| S7  | an order carrying a Stripe `paymentIntentId`                                                                    | no credential material and no payment secret in the body                       | pii       |
| S8  | an order with `handedOverAt` **and** `handedOverTo` recorded                                                    | `handedOverAt` is returned; the recipient's name appears nowhere               | pii       |

**Not applicable:** `forbidden` (no capability to lack; S4 is the ownership refusal), `round-trip`
and `conflict` (a read), `list` (a single resource), `feature-gate` (not gated), `validation` (the
only input is a path id, covered by S3), `locale` (no translatable content), `ratelimit` (the
`authenticated-read` tier default, asserted once for the family on `GET /me/orders/`).
