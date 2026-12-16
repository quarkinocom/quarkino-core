---
id: PATCH /admin/entries/{id}/rows/{rowId}
auth: admin
feature: "—"
test: test/endpoint/admin/entry-layout.test.ts
dependsOn:
  - GET /admin/entries/{id}/rows
settings: []
i18n: n/a
notes: "AC3 — the refuse-then-force shape, except this one has no force. A reshape that would drop an occupied column is refused naming how many blocks, and there is deliberately no way to override it."
---

# PATCH /admin/entries/{id}/rows/{rowId} — scenarios

- **Auth:** admin · **Permission:** `content_types.edit` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}/rows`
- **Test:** `test/endpoint/admin/entry-layout.test.ts`

## Narrowing a row is the destructive direction, and it is the only one guarded

A reshape rewrites the row's columns to the new shape's widths. Widening — `6-6` to `4-4-4` — adds a
column and touches nothing. Narrowing — `4-4-4` to `12` — **vacates** the columns past the new
count, and whatever was in them has nowhere to go:

```ts
const vacated = row.columns.slice(widths.length);
const occupied = await countBlocksInColumns(vacated.map((c) => c.id));
if (occupied > 0)
  throw new BadRequestError({
    messageKey: "layout.reshape_would_discard_blocks",
    params: { rowId, blocks: occupied },
  });
```

The count is in the message, which is what AC3 asks for and what makes the refusal actionable: an
editor told "2 blocks" knows to go and move two things, where "this would discard content" leaves
them hunting.

**Unlike the delete beside it, there is no `force`.** That asymmetry is the interesting part of this
endpoint and it reads as deliberate: deleting a row is an editor saying "remove this", and the force
flag confirms they meant the blocks too. Reshaping is an editor saying "make this narrower", and
discarding their content is never what they asked for — the blocks can be moved out first, and then
the reshape succeeds with no data lost. The scenarios assert both halves so the absence is on the
record as a decision rather than an omission.

## Nothing moves when it is refused

The refusal happens before `reshapeRow`, so the row keeps its old shape and every column keeps its
blocks. The scenario reads the composition back after the refusal rather than trusting the status
code, which is the round-trip discipline applied to a _non_-write.

## Re-parenting is not available here, on purpose

`reshapeRowBodySchema` declares only `shape` — deliberately not `rowBodySchema`, whose comment says
why: moving a row between parents is T46.1d's operation with T46.1d's validation, and letting a
reshape carry `parentBlockId` quietly would be a second way to move a row that skips the depth and
container checks. `{"shape":"12","parentBlockId":"…"}` is a 400 naming the unknown field.

## What is already covered elsewhere

`test/integration/layout-rows.test.ts` owns the service-level refusal naming the block count (its
AC1) and the reshape whose vacated columns are empty (the surviving column keeps its blocks). This
file asserts the wire contract, the unchanged-after-refusal round-trip and the status classes.

## Scenarios

| #   | Given / When                                                    | Then                                                                      | Class        |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------ |
| 1   | `6-6` widened to `4-4-4`, both columns empty                    | 200; three columns of width 4                                             | `happy`      |
| 2   | `4-4-4` narrowed to `12` with only the first column occupied    | 200; one column of width 12, its blocks intact                            | `happy`      |
| 3   | Either reshape, read back                                       | the persisted shape and derived widths, and the surviving column's blocks | `round-trip` |
| 4   | 🔴 `4-4-4` narrowed to `12` with two blocks in the third column | 400 naming the row and the count `2`                                      | `validation` |
| 5   | The composition after that refusal                              | unchanged — still `4-4-4`, still holding both blocks                      | `round-trip` |
| 6   | `{"shape":"5-7"}`                                               | 400 `REQUEST_VALIDATION` naming `shape` and the eight allowed values      | `validation` |
| 7   | `{"shape":"12","parentBlockId":"…"}`                            | 400 `REQUEST_VALIDATION`, `parentBlockId` = "Unknown field."              | `validation` |
| 8   | A `rowId` belonging to a different entry                        | 404 `NOT_FOUND` — the row is not addressable from this page               | `notfound`   |
| 9   | An unknown entry id, and an unknown row id                      | 404 both times                                                            | `notfound`   |
| 10  | An entry whose type never turned layout on                      | 400 naming the switch                                                     | `validation` |
| 11  | No cookie, then a garbage token                                 | 401 both times                                                            | `unauth`     |
| 12  | An admin without `content:manage`                               | 403 `FORBIDDEN`                                                           | `forbidden`  |
| 13  | 🔴 An editor acting in A reshapes a row of B's entry            | **should** 404; today 200 — `skip`, #966                                  | `ownership`  |

**Not applicable.** `conflict` — a reshape carries no version and races on a single row are resolved
by the last write; the optimistic control is on the two rearrangement endpoints, where a partial
interleave would corrupt an ordering rather than overwrite one field. `list`, `locale`, `pii`,
`ratelimit`, `feature-gate`.
