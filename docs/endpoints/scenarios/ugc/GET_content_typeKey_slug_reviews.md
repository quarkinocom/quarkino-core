---
id: GET /content/{typeKey}/{slug}/reviews
auth: public
feature: reviews
test: test/endpoint/ugc/ugc-reviews.test.ts
dependsOn:
  - POST /content/{typeKey}/{slug}/reviews
settings:
  - reviews_verified_purchase
i18n: "?locale selects the ENTRY translation, not the reviews"
notes: "🔴 With display off the LIST is empty but the rating summary is still served — the one place the two reads differ."
---

# GET /content/{typeKey}/{slug}/reviews — scenarios

- **Auth:** optional — a signed-in viewer gets `myReaction` on each item
- **Feature:** `reviews`
- **Test:** `test/endpoint/ugc/ugc-reviews.test.ts`

## The aggregate is the part that can be wrong quietly

`{ average, count, breakdown }` is computed by two separate queries — an `aggregate` and a `groupBy`
— each of which repeats the same four-part filter: approved, not private, not deleted, rating not
null. Four conditions written twice in two different Prisma shapes is precisely where a moderation
rule goes missing on one side, and the symptom is a star average that includes a held review while
the list below it does not. The scenarios seed one review of each disposition and assert **both** the
list and every field of the summary against the same fixture.

`count` is the number of **rated** reviews, not the number of reviews: a star-less review is a
legitimate post and is listed, but it must not drag the average. That is asserted directly, because
the two numbers agree in any fixture where every review carries a rating — which is what a casual
fixture would build.

## 🔴 Display off empties the list but keeps the summary

`getPublicReviews` computes the summary **before** the `displayActive` check and returns it either
way, while `getPublicComments` returns nothing at all in the same state. An operator who switches
display off to take reviews down still publishes the star average and the per-star breakdown.

It is plausible as a deliberate choice — a product page that shows stars without a review list is an
ordinary design — but nothing in the code says so, and the comments path makes the opposite choice
three lines away. Filed as [#899](../../../../issues/899) so the decision gets recorded one way or
the other; the scenario pins today's behaviour and links the issue, so a change is visible rather
than silent.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

The review list reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. A member whose entitlements open the page reads this surface
too. Proved in `test/endpoint/public/members-only-entry-surfaces.test.ts` (guest, signed-in non-member, member, other storefront).

## 🔒 A signed-in reader's review list is never publicly cached (F-057)

A guest's answer keeps the public directive (`public, max-age=30` with its ETag). A caller who sends a
credential gets `Cache-Control: private, max-age=0, no-store`, because the answer can carry what only
that reader may see (their own pending post), and a shared cache that stored it would hand it to the
next reader. Both answers carry `Vary: Cookie, Authorization`, so a cache that does store the guest copy
keys it apart from a signed-in one. Proved in `test/endpoint/ugc/ugc-comments.test.ts`.

## Scenarios

| #   | Given / When                                                                               | Then                                                                                                      | Class        |
| --- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | Two approved rated reviews and one approved star-less one                                  | 200; three items; `count` is 2 and the average covers only the rated pair                                 | happy        |
| S2  | A **different input**: `sort=top`, then `sort=helpful`                                     | ordered by rating, then by likes — a different first item in each                                         | happy        |
| S3  | 🔴 A pending, a rejected and a private review beside an approved one (AC1)                 | one item; and the summary counts only the approved one, in `average`, `count` **and** `breakdown`         | happy        |
| S4  | `pageSize=101`, `page=0`, `sort=best`                                                      | 400 `REQUEST_VALIDATION` naming the field                                                                 | validation   |
| S5  | An entry with no reviews                                                                   | 200, `items: []`, `count: 0`, `average: null`, `breakdown: {}`                                            | list         |
| S6  | 🔴 `displayActive: false` with approved reviews present                                    | 200, `items: []`, and the summary still populated — pinned, see above                                     | list         |
| S7  | Unknown type, unknown slug, non-UGC type, draft entry                                      | 404 in the standard envelope                                                                              | notfound     |
| S8  | 🔴 A review whose author gave an email and a mobile, read as a guest                       | the raw body carries the name and company, and neither the email nor the mobile                           | pii          |
| S9  | A signed-in viewer who liked one review reads the list                                     | `myReaction: 1` on that item and `0` on the other                                                         | happy        |
| S10 | The same read twice, the second with `If-None-Match`                                       | 304 with an empty body                                                                                    | happy        |
| S11 | `?locale=fa` against a translated entry, then `?locale=zz`                                 | the fa entry's reviews, then 404                                                                          | locale       |
| S12 | The `reviews` feature off                                                                  | 404 while comments still answer                                                                           | feature-gate |
| S13 | 🔒 a members-only entry, as a guest and as a signed-in non-member (F-054)                  | 404, the unknown-slug envelope                                                                            | notfound     |
| S14 | 🔒 the same entry as a member; a public entry on another organisation's storefront (F-054) | 200 for the member; 404 on the foreign storefront                                                         | feature-gate |
| S15 | 🔒 the same URL as a guest, then signed in (F-057)                                         | guest: public directive; signed in: `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both | happy        |
| S16 | 🔴 the author of one review is deactivated, then reactivated (#251)                        | their review leaves `items`, `total` and `summary`, and comes back                                        |

## "Bought this item" (`reviews_verified_purchase`, off by default)

Every review at the top of its thread carries `verifiedPurchase`, always present. It is true only
when the setting is on and the review's author has an order that was paid and stands, placed with the
product's own organisation, with a line for this product in any of its languages (an order line names
the entry in the language it was bought in). One edited after it was paid until it owes again still
counts (#356). A pending, cancelled or refunded order, and a deposit on one never settled, is not a
purchase, and a guest's review is never marked. The badge says
that and nothing more: no order, date, amount or author id leaves. The question is asked through the
kernel's order store (`kernel.references.orders`), for this page's authors only, so the reviews
read no commerce table, and with commerce off every review is false.
Held in `test/endpoint/ugc/ugc-reviews-purchase.test.ts`.

| #   | Given / When                                                                                                                                   | Then                                                                                         | Class   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------- |
| V1  | setting off; a review by a paying buyer                                                                                                        | `verifiedPurchase: false`                                                                    | `happy` |
| V2  | 🔒 setting on; reviews by a paying buyer, a buyer of a translation, a pending, a refunded and another product's buyer, a non-buyer and a guest | true for the first two and false for the rest; no order field and no author id in the answer | `pii`   |
| V2b | setting on; an order paid and then owing after an edit, a deposit on one never settled, a cancelled one whose cash is still held               | true for the first, false for the others                                                     | `happy` |

**Not applicable:** `unauth`/`forbidden` — public by design. `round-trip`, `conflict`, `ownership` —
no write. `ratelimit` — reads are not limited; the ETag and `max-age=30` are the load control.

## 🔴 An inactive author's posts are not public (#251)

A post whose account is deactivated or deleted leaves the list, its total and every aggregate (the
average, the count and the breakdown); a guest's post stays, and reactivating the account brings its
posts back. The reads decide by the account, through one filter (`APPROVED_PUBLIC`), so a status written
by any path is honoured. Tests: `test/endpoint/ugc/ugc-inactive-authors.test.ts`.
