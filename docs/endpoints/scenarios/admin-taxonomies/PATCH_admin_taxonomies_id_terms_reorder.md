---
id: PATCH /admin/taxonomies/{id}/terms/reorder
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/{id}/terms
settings: []
i18n: error messages only
notes: "Scoped to one parent's children, atomic, and total since #975: the request must be a permutation of the siblings under the named parent, checked inside the transaction that renumbers (#881)."
---

# PATCH /admin/taxonomies/{id}/terms/reorder — scenarios

- **Auth:** admin · **Permission:** `taxonomy.edit`
- **Depends on:** `POST /admin/taxonomies/{id}/terms`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## The static segment wins over the sibling parameter, and that is worth pinning

`/:id/terms/reorder` and `/:id/terms/:termId` both match `PATCH …/terms/reorder`. Fastify's radix
router prefers the static segment, so the reorder handler wins regardless of declaration order — but
"regardless of declaration order" is a property of the router, not of this file, and the repository
already carries `notification-route-ordering.test.ts` because this class of shadowing has bitten it
before. A scenario sends a reorder body to the reorder path and a term body to a term path and
asserts each reaches the handler it named.

## What it refuses, which is most of what it should

The sibling check is a real membership test against the children of the named parent, so an unknown
id, a term from another taxonomy, a term under a _different_ parent and a root id in a child list are
all 400 `term.reorder_siblings`, before any write. An empty list is refused by the schema
(`minItems: 1`), an unknown taxonomy is a 404, and an unknown `parentId` yields an empty sibling set
so every id fails — a 400 rather than a 404, which is the one answer here that reads oddly and is
recorded rather than filed.

## What it used to accept, which was #881

The check ran in one direction: every id had to be a sibling, but **no sibling had to be an id, and no
id had to appear once**.

```
a:0 b:0 c:0                                     ← create established no order at all
{orderedTermIds:[c,b,a]}  → 200   c:0 b:1 a:2
{orderedTermIds:[a,b]}    → 200   a:0 c:0 b:1   ← a and c now tie; c silently moved to the middle
{orderedTermIds:[a,a,b]}  → 200   c:0 a:1 b:2   ← the request said "a first"
```

The public tree resolved the tie by `createdAt`, so the result was deterministic and was not what the
editor asked for — the worst combination, because it looked like the endpoint had ignored them.

Both rows are 400 now. The check is `assertPermutation` (`src/utils/ordering.ts`, #975), shared with
five other reorder surfaces, and it runs **inside the transaction that renumbers** against a sibling
set read there — not in the service, a statement earlier, against a set another request could have
grown in between. The first line of the trace above is gone too: the create appends (#881), so a fresh
vocabulary has an order before anybody drags anything.

🔴 The counterpart this document used to name as the model to copy — `PATCH
/admin/entries/{id}/blocks/reorder`, "size plus membership … in one expression" — **does not catch a
duplicate**. `[a,a,b,c]` over `{a,b,c}` has three distinct ids and four entries, so the sizes agree
and every id belongs. Copying it would have reproduced the defect. The third condition
(`want.size === requested.length`) is what separates them, and it is the one the shared guard adds.

## Not applicable

- **conflict** — a reorder cannot collide; it is a total assignment over the ids it is given.
- **feature-gate**, **ratelimit**, **list**, **pii**, **locale** — no flag, no limiter, not a
  collection, no user, error messages only.

## Scenarios

| #   | Given / When                                                                                          | Then                                                                                                                                                             | Class                  |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | All three root ids in a new order                                                                     | 200; `sortOrder` is 0,1,2 in that order; the **public tree** shows it immediately                                                                                | `happy` · `round-trip` |
| S2  | A parent's children reordered with `parentId`                                                         | 200; only that parent's children move                                                                                                                            | `happy` · `round-trip` |
| S3  | An id under a different parent, in a child list                                                       | 400 `term.reorder_siblings`; no row moved                                                                                                                        | `validation`           |
| S4  | A child's id in a **root** list                                                                       | 400; no row moved                                                                                                                                                | `validation`           |
| S5  | An id that names nothing, and one from another taxonomy                                               | 400 each; no row moved                                                                                                                                           | `validation`           |
| S6  | An unknown `parentId`                                                                                 | 400 — the sibling set is empty, so every id fails                                                                                                                | `validation`           |
| S7  | An empty `orderedTermIds`                                                                             | 400 `REQUEST_VALIDATION` with `details.fields`                                                                                                                   | `validation`           |
| S8  | An unknown taxonomy id                                                                                | 404                                                                                                                                                              | `notfound`             |
| S9  | A reorder body on `…/terms/reorder`, and a term body on `…/terms/{termId}`                            | each reaches its own handler — the static segment is not shadowed                                                                                                | `happy`                |
| S10 | No cookie, then a garbage token                                                                       | 401 both; no row moved                                                                                                                                           | `unauth`               |
| S11 | An admin holding `media:manage` only                                                                  | 403; no row moved                                                                                                                                                | `forbidden`            |
| S12 | A **subset** of the siblings                                                                          | 400; the level is untouched and the public tree still reads the authored order (#881)                                                                            | `validation`           |
| S13 | A **duplicated** id                                                                                   | 400; nothing is renumbered — the row the copied guard would have accepted (#881)                                                                                 | `validation`           |
| S14 | An operator of another organisation (a tenant) who holds the permission, writing a vocabulary or term | 403 `FORBIDDEN`, key `taxonomy.vocabularies_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
