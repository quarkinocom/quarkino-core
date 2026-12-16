---
id: GET /admin/collections/
auth: admin
feature: "—"
test: test/endpoint/admin/collections.test.ts
dependsOn:
  - POST /admin/collections/
settings: []
i18n: n/a
notes: "The rails an editor has built, one organisation's worth. Carries a COUNT of each rail's members and never the members — the one design decision in this endpoint, and the one that stops being free at a thousand."
---

# GET /admin/collections/ — scenarios

- **Auth:** admin · **Permission:** `collections.list`, reached by `content:manage` · **Tier:** `authenticated-read`, keyed by actor

## What it is, and the thing a status code does not describe

A curated collection is an editorial object whose guarantees are **database constraints** rather
than service rules: `@@unique([organizationId, key])`, a unique `position` within a collection, a
check constraint that a row names exactly one member. The list is where the first of those becomes
visible to a caller — two tenants may both hold `homepage-rail`, and this endpoint must never show
one to the other.

The design decision worth reading is what a row **omits**. `collectionSchema` carries `itemCount`
and no `items` array. A rail may hold a thousand things (#553 AC 11), and an unbounded array in a
response is the defect #730 describes for taxonomy trees: it does not degrade gradually, it is fine
until the day the response and whatever caches it are both the problem. The members are their own
paginated read.

## Scenarios

| #   | Given / When                                                           | Then                                                         | Class        |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------ | ------------ |
| 1   | An operator holding `content:manage`                                   | 200, and the rails they created                              | happy        |
| 2   | `page`, `pageSize`, `sort`                                             | the baseline list contract — bounds honoured, sort applied   | happy · list |
| 3   | An organisation with no rails                                          | `{ collections: [], total: 0, page: 1 }` — a page, not a 404 | list         |
| 4   | An undeclared query key                                                | 400 `REQUEST_VALIDATION` — #530's strict querystring         | validation   |
| 5   | Two rails created in the same millisecond, read across a page boundary | `id` breaks the tie, so neither can appear twice or vanish   | list         |
| 6   | No credentials                                                         | 401                                                          | unauth       |
| 7   | An operator without `content:manage`                                   | 403                                                          | forbidden    |
| 8   | Two organisations, each with rails                                     | only the caller's own, **`total` included**                  | ownership    |
| 9   | Any 200                                                                | no credential material, and no `items` array on a collection | pii          |

**Not applicable:** `round-trip` (a read), `conflict`, `notfound` (no id), `locale` (a collection's
title and purpose are operator prose in one language — there is no translation of a rail),
`feature-gate` (none).

## The assertion that looks redundant and is not

Every verb in this area is asserted **both** ways: refused for an operator without `content:manage`,
and **reached** by one with it. The positive half is the point. `collections` is its own resource,
and a resource declared in the catalogue that no capability expands to answers 403 to **everybody,
including a super-admin** — while every "an unauthorised actor is refused" test passes. That is
#691, it shipped, and the only thing that catches it is building an operator who holds the
capability and watching them through the gate. The actor is minted with `asAdminWithCapability`
rather than `asAdmin`, because the latter resolves upward to a system role holding more (#1014) and
would prove that a super-admin can do everything.

## `total` is part of the tenancy rule, not part of the pagination

Scenario 8 asserts the count as well as the rows. A list that filtered the page but counted the
table would answer `total: 7` over three visible rows — which tells the caller that four rails exist
somewhere they cannot see, and for a collection key that is exactly the disclosure the not-found
rule elsewhere in this area exists to prevent.
