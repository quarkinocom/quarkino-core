---
id: POST /admin/reservations/{id}/convert
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-lookups.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: []
i18n: error messages only
notes: "🔴 Refuses a missing version with 422 from the SERVICE, where the desk's own mutations answer 400 from the schema. Same rule, two statuses. Also one of #994's ten, declared since W7.6."
---

# POST /admin/reservations/{id}/convert — moving a held piece onto a draft

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk-lookups.test.ts`

## The hold is MOVED, and the row id is how you can tell

"The obvious implementation puts the unit back to `in_stock` for the length of a transaction, and a
concurrent buyer racing that window takes the piece the operator was holding for somebody on the
phone." So S1 asserts the **same reservation row** now belongs to the draft and is still `ACTIVE`. A
released-and-re-taken piece would be a new row, and the gap between the two is the window.

`test/integration/order-desk-hold-actions.test.ts` proves the race itself — the piece is never
momentarily available under a concurrent purchase — and that the price is re-resolved at conversion
rather than carried from the cart. Referenced, not repeated.

## 🔴 The same rule, refused with a different status one route over

Converting mutates the draft, so it takes the draft's version as `If-Match`. This route does **not**
declare `draftMutationHeadersSchema`, so the refusal comes from the **service**: **422
`VALIDATION_FAILED`**, with the sentence _"Send the version you read, as an If-Match header."_

Every mutating route under `/admin/orders/drafts` declares that header schema, so the same omission
there is refused by Fastify with **400 `REQUEST_VALIDATION`** before the handler runs.

Both are defensible. The pair is not obvious, and a client switching on the status handles one and
not the other. Pinned from both sides rather than filed, on the same reasoning as T30.49's soft
delete answering 200 beside a hard delete answering 204.

It also has a real consequence for the ORDER of refusals, which cost this file a scenario: the
version check runs before the hold is looked up, so a call with no `If-Match` to a hold that does not
exist answers 422 about the header rather than 404 about the hold. The first draft of S3 passed an id
that does not exist **and** no version, and was passing on the header refusal while claiming to test
the hold one.

| #   | Given / When                                | Then                                                    | Class              |
| --- | ------------------------------------------- | ------------------------------------------------------- | ------------------ |
| S1  | a live hold and an open draft               | 200; the same row, now `orderId` of the draft, `ACTIVE` | happy + round-trip |
| S2  | 🔴 no `orderId`                             | **400** — declared since #994                           | validation         |
| S3  | a hold that is not a hold (version sent)    | 404                                                     | notfound           |
| S4  | 🔴 no `If-Match`                            | **422** from the service, naming `If-Match`             | validation         |
| S5  | a hold already released                     | refused                                                 | conflict           |
| S6  | an order that is no longer a draft          | 409; the hold has not moved                             | conflict           |
| S7  | no cookie; a garbage token; `orders:manage` | 401, 401, 403                                           | unauth + forbidden |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.

## A held piece that is no longer published (F-084)

Converting a hold onto a draft goes through the same check as adding the line: if the held product is not
`PUBLISHED` the answer is 422 `order_desk.piece_not_sellable` and the hold stays where it was, unless the operator
holds `order_desk.unpublished.create`. Held in `test/endpoint/admin/order-desk-lookups.test.ts`.

## A hold another order keeps (#337)

Only a basket's hold is converted, or one whose owner was deleted. A hold under another draft or an
unpaid order is **409** `order_desk.hold_belongs_to_order` (`reference`, `orderNumber`), and two drafts
converting one hold at the same moment are one 200 and one 409. Tested in
`test/integration/order-desk-piece-ownership.test.ts`.
