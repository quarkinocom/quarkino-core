---
id: GET /shipping/offers
auth: public
feature: shipping
test: test/endpoint/shipping/offers.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Tokenless and shared-cacheable, so the answer must be a pure function of the DESTINATION and never of the caller. 🔴 It returns zoneKey and appliedRules to anonymous callers — declared, deliberate, and inconsistent with the cart's stated tax principle."
---

# GET /shipping/offers — scenarios

- **Auth:** public · **Feature:** `shipping`
- **Test:** `test/endpoint/shipping/offers.test.ts`

## 🔴 Shared-cacheable, therefore caller-independent

The route is tokenless and its answer is cached for everyone, because rates change rarely. That makes
one property load-bearing rather than merely tidy: **the response must be a pure function of the
destination.** Anything that varied by caller — a customer-group rate, a personal discount — would be
computed once and then served to the next visitor from cache.

S6 asserts a signed-in caller and an anonymous one get byte-identical answers. It is the scenario
that would catch a per-customer rate being added later without anyone thinking about the cache.

S5 belongs to the same argument: `additionalProperties: false` on a shared-cached endpoint stops a
caller inventing query parameters, which is how a cache key gets poisoned.

## Two lists, not one list with a flag

`offers` and `pickup` are separate arrays. A storefront renders them as different choices — one asks
for an address and a courier, the other does not — and collapsing them would push that distinction
onto every client. Both keys are always present even when empty, so a client never has to tell absent
from empty.

## The empty set is a real answer, and `unavailableReason` is a different one

A destination the shop does not serve returns empty arrays and a **200**. The customer asked a
reasonable question and "nowhere from here" is an answer; a 404 would read as a broken page.

`unavailableReason` is present only when the shop has turned shipping **off entirely** (T29.16), and
that is a genuinely different thing from "we do not ship there". Recorded because the two look alike
from the client's side and the distinction is what lets a storefront say something true.

## 🔴 What an anonymous caller is told about the shop — checked, and handed up rather than filed

The response carries `zoneKey` (the shipping zone's **database id**, e.g. `cmtvsn93q000oykceo…`) and
`appliedRules` (e.g. `["zone_flat"]`, the pricing rule that produced the number). Both are
**explicitly declared in `offerSchema`**, so this is a choice rather than a leak through a permissive
schema, and S8 asserts they are still there so it stays a choice.

It is recorded because it sits oddly beside the cart. `cart.schemas.ts`'s tax breakdown carries:

> Deliberately NOT the rate id, the zone or the class: a customer is told what they are paying, never
> how the shop is configured (AC9).

Same codebase, opposite answers, on the two halves of one checkout page.

**Why it is not filed as a defect.** Neither value is reachable by any other public endpoint, and
neither shows what the shop **paid** — which is the thing S8 does assert can never appear. So it is a
coherence question for the owner, not a leak. Filing it would have implied a defect that cannot be
demonstrated; naming the inconsistency here and handing it up is the honest handling.

| #   | Given / When                                     | Then                                                                                                        | Class      |
| --- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | an EU destination                                | 200; both `offers` and `pickup` present, and not both empty                                                 | happy      |
| S2  | a second input — a non-EU destination            | 200, resolved independently                                                                                 | happy      |
| S3  | 🔴 no `country` at all                           | 400 naming `country`                                                                                        | validation |
| S4  | a one-letter code, then a five-letter one        | 400 both — refused, not guessed at                                                                          | validation |
| S5  | an undeclared query parameter                    | 400 — a shared-cached endpoint must not take invented parameters                                            | validation |
| S6  | 🔴 the same destination, signed in and anonymous | **byte-identical** answers — the cache serves one to the other                                              | ownership  |
| S7  | a destination the shop does not serve            | 200 with empty arrays — not a 404                                                                           | list       |
| S8  | 🔴 the serialised body                           | no `carrierAccount`/`costMinor`/`marginMinor`; `zoneKey` and `appliedRules` **are** present, by declaration | pii        |

**Not applicable:** `unauth`/`forbidden` (public by necessity — a customer compares shipping before
they have an account), `notfound` (an unserved destination is S7's empty answer), `conflict`,
`round-trip` (a read that writes nothing), `locale` (method titles are shop-authored; a per-locale
title would be a content-model change), `feature-gate` for a _per-offer_ toggle — the `shipping`
feature gates this whole prefix, and `unavailableReason` covers the shop-level off switch,
`ratelimit` (the `public-unauthenticated` tier; not asserted by exhausting it, because the limiter's
state is not reset between tests the way the database is).
