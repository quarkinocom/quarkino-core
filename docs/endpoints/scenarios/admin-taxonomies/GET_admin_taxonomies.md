---
id: GET /admin/taxonomies/
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/
settings: []
i18n: error messages only
notes: "A flat paginated list of the vocabularies themselves — the tree lives on the detail read. Sortable by key and createdAt only; direction is the '-' prefix, there is no order parameter."
---

# GET /admin/taxonomies/ — scenarios

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Auth:** admin · **Permission:** `taxonomy.list` (expanded from `taxonomy:manage`)
- **Depends on:** `POST /admin/taxonomies/`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## The list is deliberately not the tree

A taxonomy's terms can number up to a thousand (`MAX_TERMS_PER_TAXONOMY`), and the tree is consumed
whole. Putting it on a list row would make every page of this endpoint carry every vocabulary's whole
vocabulary. So the list returns the taxonomy record and nothing beneath it, and the assembled tree is
the **detail** read's job. A scenario asserts the absence, because "the list does not carry terms" is
a decision that reads as an oversight the first time somebody needs them.

## What the list contract will take

`key` and `createdAt` are sortable and nothing else. There is no `order` parameter — direction is
the `-` prefix on `sort`, the instance-wide convention from #544, and the thing a new client is
most likely to guess wrong. Both wrong guesses answer 400 with `details.fields` naming the
parameter and, for `sort`, the permitted set.

## Not applicable

- **round-trip** — a read.
- **conflict**, **feature-gate**, **ratelimit** — no create, no flag, no limiter on the admin surface.
- **pii** — vocabularies carry no user.
- **locale** — a taxonomy's own `name` is translatable, but the localized value is served by the
  **public** read; this list is the editor's own view and shows the base record. Error messages only.

## Scenarios

| #   | Given / When                                       | Then                                                                                  | Class                 |
| --- | -------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------- |
| S1  | Two taxonomies exist                               | 200, both rows, with `key`, `hierarchical`, `contentTypeKeys`, `isActive`             | `happy`               |
| S2  | A taxonomy with terms                              | 200, and the row carries **no** `terms` — the tree is the detail read's               | `happy`               |
| S3  | No taxonomies at all                               | 200 with an empty array and `total: 0`                                                | `list`                |
| S4  | Three taxonomies, `?page=2&pageSize=2`             | 200, one row, `total: 3`                                                              | `list`                |
| S5  | `?sort=-key`, then `?sort=nope`, then `?order=asc` | 200 descending, then 400 naming `sort` and the permitted set, then 400 naming `order` | `list` · `validation` |
| S6  | A deactivated taxonomy                             | 200 and **present** — the admin list is not the public one                            | `happy`               |
| S9  | `?hierarchical=true`, then `false`                 | only the trees, then only the flat ones; `total` counts the same                      | `list`                |
| S7  | No cookie, then a garbage token                    | 401 both, standard envelope                                                           | `unauth`              |
| S8  | An admin holding `media:manage` only               | 403                                                                                   | `forbidden`           |
