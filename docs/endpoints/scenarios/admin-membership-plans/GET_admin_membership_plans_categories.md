---
id: GET /admin/membership-plans/categories
auth: admin
feature: "—"
test: test/endpoint/admin/membership-plans.test.ts
dependsOn:
  - POST /admin/membership-plans/categories
settings: []
i18n: n/a
notes: "Unpaginated on purpose: the set is bounded by how many exclusivity groups one shop has, which is a handful."
---

# GET /admin/membership-plans/categories — scenarios

- **Auth:** admin · **Permission:** `membership_plans.list`
- **Test:** `test/endpoint/admin/membership-plans.test.ts`

## What a category is, and why it is a row

A category is the unit the one-active-membership-per-category rule is checked against. It exists as a
row rather than as free text on a plan so that a typo cannot invent a category and let a customer hold
two memberships that were meant to exclude each other.

## It serialises correctly, and that is informative

`planCategoryListResponseSchema` describes the envelope (`{ categories: [...] }`) and this endpoint
works. Its sibling `POST /categories` declares the bare category against a `{ category }` body and
answers 500. Two schemas beside each other in one file, one right and one wrong — which is the evidence
that **#1042** is a slip rather than a design, and the reason the repair is four lines.

## Unpaginated, deliberately

No page metadata. The set is bounded by how many exclusivity groups a shop has, and the screen it feeds
shows all of them. `test/endpoint/_meta/list-pagination-contract.test.ts` is where an unpaginated list
response has to declare itself; this one is already in it.

## Not applicable

- `round-trip`, `conflict`, `notfound` — a read of a whole collection with no id.
- `locale`, `feature-gate`, `ratelimit` — nothing translated, no flag, not rate-limited.
- `ownership` — the organisation reach; see the plan list document.

## Scenarios

| #   | Given / When                                                   | Then                                                                    | Class     |
| --- | -------------------------------------------------------------- | ----------------------------------------------------------------------- | --------- |
| S1  | Two categories, created out of key order                       | 200, sorted by `key`, both present with their descriptions              | happy     |
| S2  | No categories at all                                           | 200 with `categories: []` — an empty shop is not an error               | list      |
| S3  | A category in another organisation                             | absent, asserted as an omission from a list that is otherwise non-empty | list      |
| S4  | The serialised body                                            | no credential material at any depth                                     | pii       |
| S5  | No cookie, then a garbage token                                | 401 both times                                                          | unauth    |
| S6  | An operator holding `content:manage` and not `settings:manage` | 403                                                                     | forbidden |
