---
id: GET /admin/coupons/
auth: admin
feature: "—"
test: test/endpoint/admin/coupons.test.ts
dependsOn:
  - POST /admin/coupons/
settings: []
i18n: error messages only
notes: "Narrowed to the acting organisation on BOTH the rows and the total — which is also how #826 shows itself: a coupon this list cannot see was created through the endpoint next door."
---

# GET /admin/coupons/ — the code list an operator works from

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Tier:** 4 · **Auth:** admin (`coupons.list` ← `coupons:manage`)
- **Test:** `test/endpoint/admin/coupons.test.ts`

## One capability, five permissions

The routes declare `coupons.list`, `coupons.view`, `coupons.create`, `coupons.edit` and
`coupons.destroy`, and all five expand from the single `coupons:manage` capability
(`legacy-aliases.ts`: `{ resources: ["coupons"], actions: MANAGE }`). An operator who may read the
code list but not change it is not expressible today. Every `forbidden` scenario in this bundle
therefore denies all five together — the refusal that exists, not the one the five names imply.

The least-privileged system role holding it is `fulfillment`. That matters beyond bookkeeping: the
neighbouring publish permission, `coupon_publish:manage`, is held by **no** system role, so an actor
built for these endpoints cannot publish a rulebook. A scenario that needs both has to mint the role.

## The total is narrowed with the rows, not after them

`listCouponsPage` builds one `whereForOrg("own_org", organizationId)` fragment and passes the same
object to `findMany` and to `count`, inside one transaction. Written as two predicates they drift, and
the drift is invisible: the page shows what the caller may see and the total reports how many rows
exist. That is the leak #531 fixed for settings, and S6 below is the scenario that would catch it
coming back.

## What the list does not say

The row is `id, code, description, isActive, rules, timesUsed, createdAt, updatedAt` and nothing else.
Two facts an operator would reasonably expect are absent:

- **`timesUsed` is a display counter and no gate reads it.** The caps derive their counts from paid
  orders (`countPaidOrdersWithCoupon`), and this column is incremented separately at settlement. A
  coupon showing `timesUsed: 3` against a `maxTotal: 5` is not making a promise.
- **No `rulebookId`.** Since M55 T55.4a a code's rules live on its rulebook, and this list cannot say
  whether a given code is decided by the `rules` shown here or by a published version that overrides
  them. See `PATCH /admin/coupons/{id}` and #830 — the same indistinguishability, from the other side.

| #   | Given / When                                                              | Then                                                                                                        | Class              |
| --- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | two codes, one described and active, one inactive                         | 200; `total` is 2 and each row carries exactly the eight documented fields                                  | happy + list       |
| S2  | no coupons at all                                                         | 200 with `coupons: []`, `total: 0`, `page: 1` — an empty page, never a 404                                  | list               |
| S3  | `?page=0`, `?pageSize=101`, `?pageSize=0`; then `?page=9` past the end    | 400 for each bound (refused, never clamped); 200 with `[]` and a truthful `total` for the page past the end | validation + list  |
| S4  | `?limit=1000`, then `?sort=id`                                            | 400 both — `additionalProperties: false` and the sort allow-list, not a silent full read                    | validation         |
| S5  | `?sort=code` then `?sort=-code`                                           | the two pages are exact reverses of each other                                                              | list               |
| S6  | 🔴 one coupon back-dated to 2020, one today; `?createdFrom=2021-01-01`    | 200 with one row **and** `total: 1` — the count is narrowed with the rows (#531)                            | list               |
| S7  | no cookie; a garbage token; a customer; an admin without `coupons:manage` | 401, 401, 403, 403                                                                                          | unauth + forbidden |
| S8  | `?rulebookId=` of one promotion, then of another organisation's           | 200 with that promotion's codes and their total; none of the other shop's (#222)                            | list + ownership   |

**Not applicable:** `round-trip` (no write), `conflict`, `ownership` (organisation-scoped, not
per-operator), `feature-gate` (instance-wide, unflagged), `locale` (a coupon's description is authored
in one language today), `pii` (no user object), `ratelimit` (admin default tier).
