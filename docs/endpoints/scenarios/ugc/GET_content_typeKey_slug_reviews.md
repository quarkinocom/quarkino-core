---
id: GET /content/{typeKey}/{slug}/reviews
auth: public
feature: reviews
test: test/endpoint/ugc/ugc-reviews.test.ts
dependsOn:
  - POST /content/{typeKey}/{slug}/reviews
settings: []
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

## Scenarios

| #   | Given / When                                                               | Then                                                                                              | Class        |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------ |
| S1  | Two approved rated reviews and one approved star-less one                  | 200; three items; `count` is 2 and the average covers only the rated pair                         | happy        |
| S2  | A **different input**: `sort=top`, then `sort=helpful`                     | ordered by rating, then by likes — a different first item in each                                 | happy        |
| S3  | 🔴 A pending, a rejected and a private review beside an approved one (AC1) | one item; and the summary counts only the approved one, in `average`, `count` **and** `breakdown` | happy        |
| S4  | `pageSize=101`, `page=0`, `sort=best`                                      | 400 `REQUEST_VALIDATION` naming the field                                                         | validation   |
| S5  | An entry with no reviews                                                   | 200, `items: []`, `count: 0`, `average: null`, `breakdown: {}`                                    | list         |
| S6  | 🔴 `displayActive: false` with approved reviews present                    | 200, `items: []`, and the summary still populated — pinned, see above                             | list         |
| S7  | Unknown type, unknown slug, non-UGC type, draft entry                      | 404 in the standard envelope                                                                      | notfound     |
| S8  | 🔴 A review whose author gave an email and a mobile, read as a guest       | the raw body carries the name and company, and neither the email nor the mobile                   | pii          |
| S9  | A signed-in viewer who liked one review reads the list                     | `myReaction: 1` on that item and `0` on the other                                                 | happy        |
| S10 | The same read twice, the second with `If-None-Match`                       | 304 with an empty body                                                                            | happy        |
| S11 | `?locale=fa` against a translated entry, then `?locale=zz`                 | the fa entry's reviews, then 404                                                                  | locale       |
| S12 | The `reviews` feature off                                                  | 404 while comments still answer                                                                   | feature-gate |

**Not applicable:** `unauth`/`forbidden` — public by design. `round-trip`, `conflict`, `ownership` —
no write. `ratelimit` — reads are not limited; the ETag and `max-age=30` are the load control.
