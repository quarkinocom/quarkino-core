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

## What the order page reads without another call

The page of an order used to ask four other endpoints for what it draws: the workflow for the state's
group and name, the payments for the latest attempt, the slot for the seat, the catalogue for each
line's picture and link. The order answers them now, computed once for the page (one read each,
whatever the page holds), and they are `required` on `CustomerOrder`. They are declared optional on
the shared `Order` component, which the operator's reads serialise and do not fill. `statusLabel` is
the name the `order.state_changed` email uses (`state-label.ts`). `lastPayment` is the record
`GET /me/payments/{id}` answers, cut to what the page shows; no gateway reference reaches it. `slug`
and `image` are the catalogue's today, null for a product that is gone or unpublished: the line is
the order's, the page is the catalogue's. `lineTotalCents` is one definition, the agreed price where
there is one, times the quantity, before the order's discount, shipping and tax.

## 🔒 The refunds a customer reads

`refunds` lists the money that went back, oldest first, and is an empty array when none did, never
absent. Each entry is `amountCents`, `currency`, `at`, `status` and `destination`, with `method`:
the allow-list `CUSTOMER_ORDER_REFUND_FIELDS`, read by the schema and the presenter. Money back to a
payment method is a refund attempt the gateway has not refused, or a return an operator recorded by
hand: `succeeded` once it answered yes (a return by hand always is), `pending` while it has not
answered or never did. A refused attempt moved nothing and is not listed; the shop's next try is.
`method` is the way THAT refund went, by its key and name (empty when the shop has no name for it):
for a gateway refund, the method the gateway's own payment was made with, else the gateway; for a
return by hand, how it was given back. It is never the order's latest payment, which a later payment
by hand would change (R10). The destination is `original_method` for a gateway refund and for a
return made a way the money came in, `other_method` for a return made another way (R9). Money back
as store credit (`wallet`) is a credit to the buyer's wallet about the order: always `succeeded`,
`method` null. `lastPayment` reads money that came in only, so a return is never shown as the last
payment (R9).

A refund made at the gateway's own site, part or whole, is listed too: the gateway's notice writes
an attempt for what it adds to the order's refunded total, `succeeded`, `original_method`. So
whichever way the money went back, the entries add up to the order's refunded total plus what went
back to the wallet (R11). Before, the gateway's own refunds were missing from the list, and a whole
one was missing from the order's total as well.

The attempt row holds the gateway's references, the idempotency key, the refusal in the gateway's
words, the operator who resolved a stuck refund and their note. None is selected (R6). A page of
orders reads its refunds in one query for the attempts and one for the credits (R8). The same list is
on `GET /me/orders/`, on `POST /orders/lookup` and on the cancellation's and the withdrawal's answers,
which render the order the same way. It is not on `POST /orders/lookup/phone` (R7).

## The asymmetry in the handover fields

`handedOverAt` is on the customer's shape and `handedOverTo` is not (D50.7). The recipient is
frequently a third party — a concierge, a neighbour — and their name is that person's data, not the
buyer's. The pair travels together on the admin shape because the recipient without the operator who
recorded them is half a chain of custody. S8 asserts the split by setting both and checking only one
comes back, plus the name's absence from the raw body.

| #    | Given / When                                                                                                                                                                       | Then                                                                                                                                                                                                                                   | Class     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| S1   | an order in `pending_payment`, then one in `delivered`                                                                                                                             | 200 both times, with the lines and the money — two states, not one golden case                                                                                                                                                         | happy     |
| S2   | 🔴 another customer's id, and an id that never existed                                                                                                                             | 404 both, and the two responses are **byte-identical**                                                                                                                                                                                 | notfound  |
| S3   | an id that is not an identifier at all (`../../etc/passwd`)                                                                                                                        | refused as 404/400, never a 500                                                                                                                                                                                                        | notfound  |
| S4   | 🔴 this customer's own `draft` order                                                                                                                                               | 404 — `customerVisible` is a property of the state, not of the owner                                                                                                                                                                   | ownership |
| S5   | no cookie, then a garbage token                                                                                                                                                    | 401 both times                                                                                                                                                                                                                         | unauth    |
| S6   | 🔴 an order whose row **has** `OrderEvent`s                                                                                                                                        | the response has no `events` property — the projection, not an empty table                                                                                                                                                             | contract  |
| S6b  | 🔴 an order carrying an operator's id and a written reason on each of the six columns and on a line (**F-065**)                                                                    | 200; none of the six keys, and no `reason` or `overrideReason` on any line                                                                                                                                                             | pii       |
| S7   | an order carrying a Stripe `paymentIntentId`                                                                                                                                       | no credential material and no payment secret in the body                                                                                                                                                                               | pii       |
| S8   | an order with `handedOverAt` **and** `handedOverTo` recorded                                                                                                                       | `handedOverAt` is returned; the recipient's name appears nowhere                                                                                                                                                                       | pii       |
| S11  | an order in `pending_payment`, read in `en` and in `fa`; then a cancelled one                                                                                                      | `statusCategory` `PENDING` both; `statusLabel` in each language; `CANCELLED` for the second                                                                                                                                            | happy     |
| S12  | no payment, then a failed attempt, then a newer pending one                                                                                                                        | `lastPayment` null; the failed one in full; the newer one; no gateway reference in the body; the list the same                                                                                                                         | happy     |
| S12b | 🔒 one attempt of each kind that ended without paying, one open and one paid; a cancelled one with a note of the system's                                                          | `lastPayment.failure.reasonKey` of each, null for open and paid; an amount that did not match is `under_review`, never `declined`; the note is not in the answer; an operator's words to the payer are, beside the sentence in Persian | contract  |
| S13  | a booked seat, then the seat released                                                                                                                                              | `deliverySlot` with its date and band; then null                                                                                                                                                                                       | happy     |
| S14  | 🔴 a line of a variant with a picture, quantity 3; an agreed price; the product unpublished                                                                                        | `variant`, `slug`, `image`, `lineTotalCents` 3 × the price; then 3 × the agreed price; then `slug` and `image` null, the variant kept                                                                                                  | happy     |
| S15  | a guest order through `POST /orders/lookup`, a product without variants                                                                                                            | the same fields: `variant`, `slug`, `image` null, `lastPayment` and `deliverySlot` null                                                                                                                                                | happy     |
| S16  | 🔒 not cancelled; cancelled by the customer; by the shop with a ready reason and a note; by the shop with none; superseded                                                         | `cancellation` null; `customer`/`customer_request`; `shop`/`out_of_stock`, the note nowhere in the read or the list; `shop`/`shop_decision`; `system`/`superseded` (`cancel.test.ts` S10–S13, `supersede.test.ts` U1)                  | pii       |
| R1   | no refund                                                                                                                                                                          | `refunds` `[]` on the page, the list and the email lookup (`refunds.test.ts` R1–R11)                                                                                                                                                   | happy     |
| R2   | a partial refund to the card, the order paid with a method on record                                                                                                               | one entry, `succeeded`, `original_method`, the method's key and name, exactly the six keys                                                                                                                                             | happy     |
| R3   | two partial refunds and a refused one between them                                                                                                                                 | the two, oldest first; the refused one absent; with no payment on record, `method` names the gateway                                                                                                                                   | happy     |
| R4   | store credit given back for the order                                                                                                                                              | one `wallet` entry, `succeeded`, `method` null                                                                                                                                                                                         | happy     |
| R5   | a refund not yet answered, and one nobody heard back from                                                                                                                          | both `pending`; the first dated when it was asked for                                                                                                                                                                                  | happy     |
| R6   | 🔒 gateway references, an idempotency key, a refusal, an operator's id and note on the attempts                                                                                    | none of them in the page, the list or the email lookup                                                                                                                                                                                 | pii       |
| R7   | the same order through `POST /orders/lookup/phone`                                                                                                                                 | no `refunds` key                                                                                                                                                                                                                       | pii       |
| R8   | a page of four orders, each with a card and a wallet refund                                                                                                                        | both kinds on each; one query for the attempts, one for the credits                                                                                                                                                                    | contract  |
| R9   | paid by bank transfer at the desk; part returned in cash, part by transfer                                                                                                         | the cash one `other_method` with `cash`; the transfer one `original_method` with the shop's name for it; `lastPayment` the transfer that came in                                                                                       | happy     |
| R10  | paid by card, then the rest in cash; a card refund and a cash return                                                                                                               | the card refund `original_method` with `stripe`, not the later cash; the cash return `original_method` with `cash`                                                                                                                     | happy     |
| R11  | 🔴 one order refunded every way in turn: a claim, a dashboard part, the same notice again, cash by hand, the rest of the card from the dashboard, the last cash, the wallet's part | after each, the refunds add up to the order's refunded total plus the wallet's credits; €120 in all at the end                                                                                                                         | contract  |

**Not applicable:** `forbidden` (no capability to lack; S4 is the ownership refusal), `round-trip`
and `conflict` (a read), `list` (a single resource), `feature-gate` (not gated), `validation` (the
only input is a path id, covered by S3), `locale` (no translatable content), `ratelimit` (the
`authenticated-read` tier default, asserted once for the family on `GET /me/orders/`).
