---
id: PATCH /admin/entries/{id}/layout/arrange
auth: admin
feature: "—"
test: test/endpoint/admin/entry-layout.test.ts
dependsOn:
  - GET /admin/entries/{id}/rows
settings: []
i18n: n/a
notes: "One endpoint for reorder-within and move-between, because they are the same write — two endpoints would mean a drag across columns is two requests with a visible page in between."
---

# PATCH /admin/entries/{id}/layout/arrange — scenarios

- **Auth:** admin · **Permission:** `content_types.edit` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}/rows`
- **Test:** `test/endpoint/admin/entry-layout.test.ts`

## Why moving and reordering are one endpoint

The repository says it plainly: they are the same write, and giving each its own endpoint would mean
a drag from one column to another is two requests with a visible half-moved page in between. So the
body declares the arrangement of a set of columns, and the arrangement is **total over the columns it
names**:

```ts
const present = await tx.entryBlock.findMany({ where: { columnId: { in: columnIds } } });
assertSameSet(
  present.map((b) => b.id),
  declared,
  "arrangeBlocks: blocks",
);
```

Every block currently in one of the named columns must appear exactly once in the declaration. That
is what stops a move silently dropping a block by omitting it — the same completeness rule the row
reorder uses, from the same helper, and the same rule four other surfaces in this milestone are
missing.

A second `assertSameSet` runs first, over the **columns**: every named column must belong to this
entry. Without it an arrangement could move a block onto somebody else's page by naming a column id
from it. Worth noting beside #966, which is the same class of reach arriving through the entry id
rather than through a column id — this guard is present and correct, and the one on the entry is not.

## Three ways to be refused, and only one of them is about ordering

```
a column id from another entry            → 400  the arrangement message
a block omitted from a named column       → 400  the same
a stale but parseable version             → 409
```

Before any of that, `assertAffectedRowsResolve` walks every row a named column belongs to and
re-checks that its widths still match its shape. That is the belt-and-braces the service comments
describe: a row that became unresolvable by any route at all should be named rather than rendered,
so an arrangement will not quietly build on top of a broken row.

## The version is the same mechanism as the reorder

`claimVersion` inside the transaction, `409` when it claims zero rows. AC6's "dies partway leaves the
page byte-identical" and AC7's "the second editor is refused" are two views of that one conditional
update. `test/integration/layout-rearrange.test.ts` owns both, including the injected failure on the
transaction's own client — and its status assertion used to be deliberately loose (`>= 400`), which
is what hid #968's second half: a genuine server fault inside the transaction was reported as a
`400`. It asserts `500` now, and the wrapper re-throws what it does not recognise, so the looseness
has nothing left to hide.

## What is already covered elsewhere

`layout-rearrange.test.ts` owns the eight-block reorder, the single history batch, the move between
columns of one row, the refusal to move onto a row that does not resolve, the injected
mid-transaction failure, both concurrency scenarios and the deterministic read order. This file owns
the wire contract and the status classes.

## Scenarios

| #   | Given / When                                                     | Then                                                            | Class        |
| --- | ---------------------------------------------------------------- | --------------------------------------------------------------- | ------------ |
| 1   | Three blocks in one column, declared in reverse                  | 200; the returned composition has them reversed                 | `happy`      |
| 2   | A block moved from the first column to the second, both declared | 200; it is in the second                                        | `happy`      |
| 3   | Read back through `GET …/rows`                                   | the persisted `columnId` and `sortOrder` for every block        | `round-trip` |
| 4   | 🔴 A named column whose blocks are not all declared              | 400; nothing moved                                              | `validation` |
| 5   | A column id belonging to another entry                           | 400; nothing moved                                              | `validation` |
| 6   | `columns: []`                                                    | 400 `REQUEST_VALIDATION` naming `columns`                       | `validation` |
| 7   | A body with no `expectedVersion`                                 | 400 `REQUEST_VALIDATION` naming it required                     | `validation` |
| 8   | 🔴 A stale but parseable version                                 | 409 `CONFLICT`, and nothing moved                               | `conflict`   |
| 9   | An unknown entry id                                              | 404                                                             | `notfound`   |
| 10  | An entry whose type never turned layout on                       | 400 naming the switch                                           | `validation` |
| 11  | No cookie, then a garbage token                                  | 401 both times                                                  | `unauth`     |
| 12  | An admin without `content:manage`                                | 403 `FORBIDDEN`                                                 | `forbidden`  |
| 13  | 🔴 An editor acting in A arranges B's page                       | **should** 404; today it reaches the arrangement — `skip`, #966 | `ownership`  |

**Not applicable.** `list`, `locale`, `pii`, `ratelimit`, `feature-gate`.
