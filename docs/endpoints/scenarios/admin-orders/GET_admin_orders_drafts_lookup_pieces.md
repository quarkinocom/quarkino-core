---
id: GET /admin/orders/drafts/lookup/pieces
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-lookups.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Two refusals that look the same and are not: an unsellable piece comes back MARKED, an unpublished one comes back ABSENT."
---

# GET /admin/orders/drafts/lookup/pieces — finding the piece being discussed

- **Tier:** 3 · **Auth:** admin (`order_desk.view`) · **Rate limit:** 60/min per operator
- **Test:** `test/endpoint/admin/order-desk-lookups.test.ts`

## Marked and absent are opposite answers to opposite questions

A piece that **cannot be sold** comes back with `sellable: false`. Hiding it would answer the
operator's question with silence, and an operator who gets silence asks again or promises it on the
phone.

A piece that is **unpublished** is absent entirely for an operator without
`order_desk.unpublished.create` — not refused. A 403 would confirm that the reference they typed
names something real, which is the one thing an operator who may not sell it should not learn.

Both are in this file because they are the two halves of one design decision, and reading them apart
makes each look arbitrary.

## The budget is the looser of the pair, and that is the assertion

60 a minute against the customer search's 30. The comparison is asserted on the **customer** page,
because that is where the criterion's claim lives — see S8 there. Recorded here so the pair is
visible from both sides.

| #   | Given / When                                  | Then                                               | Class              |
| --- | --------------------------------------------- | -------------------------------------------------- | ------------------ |
| S1  | a published, in-stock piece                   | 200; the reference and `sellable: true`            | happy              |
| S2  | a sold piece                                  | present, `sellable: false` — marked, never hidden  | happy              |
| S3  | an unpublished piece, two different operators | visible with the capability; **absent** without it | forbidden          |
| S4  | `?q=R`; no `q`                                | 422; 400 `REQUEST_VALIDATION`                      | validation         |
| S5  | no cookie; a garbage token; `orders:manage`   | 401, 401, 403                                      | unauth + forbidden |

**Not applicable:** `notfound` (a search answers with an empty set), `conflict`, `round-trip`,
`ownership`, `feature-gate`, `locale`, `pii`, `list`.

## A product sold by variant (M79 IDEA-79.4, #1350)

A piece sold by variant carries `variants`: what an operator chooses from, since the desk refuses
the product without one. Read in one query for the page, and priced in the page's one pass. Held in
`test/endpoint/admin/order-desk-variants.test.ts`.

| #   | Given / When                                                    | Then                                                                                                 | Class |
| --- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----- |
| V7  | a shirt in two sizes, one retired, beside a product without any | the shirt lists the size on sale with its code, option, availability and own price; the other no key | happy |
