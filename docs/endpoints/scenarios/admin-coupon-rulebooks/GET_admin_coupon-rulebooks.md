---
id: GET /admin/coupon-rulebooks/
auth: admin
feature: "—"
test: test/endpoint/admin/coupon-rulebooks.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "The promotions behind the codes. Gated on coupons.list, and narrowed to the acting organisation on the rows AND the total."
---

# GET /admin/coupon-rulebooks/ — the promotions an operator works from

A rulebook is the promotion; the codes are the doors into it. This is the list an operator starts from,
and it is the least interesting of the seven endpoints — which is worth saying, because the bundle's
risk is concentrated entirely in the publish.

Newest first by default, sortable by name and by either date, and paginated.

## The total is narrowed with the rows, and here that is a disclosure

The usual reason to pin a list's total is #531: a page from one predicate beside a count from another is
simply wrong. On this endpoint there is a second reason. A narrowed page beside an unnarrowed count tells
the caller **how many promotions exist in other organisations** — a small number, arriving reliably, that
nothing else on the admin surface would give them.

## Scenarios

| #   | Given / When                                      | Then                                                               | Class              |
| --- | ------------------------------------------------- | ------------------------------------------------------------------ | ------------------ |
| S1  | two rulebooks                                     | 200; newest first, with `total`, `page` and `pageSize` beside them | happy              |
| S2  | three rulebooks, asked two at a time              | 200; two then one, and `total` is 3 on **both** pages              | list               |
| S3  | an instance with no promotions                    | 200 with an empty array — a page, not a 404                        | list               |
| S4  | `?sort=name` and then `?sort=-name`               | 200; the second is the first reversed                              | list               |
| S5  | `?draft=1`, `?page=0`, `?pageSize=1000`           | 400 `REQUEST_VALIDATION` for each                                  | validation         |
| S6  | one rulebook here and one in another organisation | 200; one row, and `total` is 1                                     | 🔒 security        |
| S7  | a guest, then an operator holding `media:manage`  | 401, then 403 — `coupons.list` is the gate                         | unauth · forbidden |

**Not applicable.** `notfound` — a list takes no identifier. `round-trip`, `conflict` — it is a
read. `ownership` — the organisation is the scope, and S6 is that assertion. `feature-gate` — the
permission is the gate. `locale` — a rulebook's name is the operator's own word. `pii` — names,
dates and rule configuration; no customer appears on a rulebook at all. `ratelimit` — the shared
authenticated-read tier.

## What the sharp one is sharp about

**S4 asserts both directions of one sort.** A single `?sort=name` assertion passes against a handler
that ignores the parameter entirely, as long as the fixtures happen to be in name order — and with two
rows, they are half the time. Reversing it and asserting the reversal is what makes the parameter
demonstrably read.
