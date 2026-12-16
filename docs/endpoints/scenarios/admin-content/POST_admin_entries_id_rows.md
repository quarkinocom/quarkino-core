---
id: POST /admin/entries/{id}/rows
auth: admin
feature: "—"
test: test/endpoint/admin/entry-layout.test.ts
dependsOn:
  - GET /admin/entries/{id}/rows
settings: []
i18n: n/a
notes: "AC1 and AC5. A row is created from a SHAPE, never from widths, so an unresolvable row has no code path rather than being refused — and the closed list is enforced by the route's own enum, which is why `5-7` is a REQUEST_VALIDATION and not a service refusal."
---

# POST /admin/entries/{id}/rows — scenarios

- **Auth:** admin · **Permission:** `content_types.create` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}/rows`
- **Test:** `test/endpoint/admin/entry-layout.test.ts`

## The closed list is the design, and the enum is where it bites

Eight shapes, `12` through `3-9`, each declaring its widths and the milestone that added it. A row
takes a shape and the columns are **derived** from it, so there is no path that writes a `6-6` row
with three columns — the unresolvable row is impossible rather than refused.

AC1 asks that a combination merely summing to twelve be refused too, and it is, one layer earlier
than the criterion implies:

```
POST /admin/entries/{id}/rows  {"shape":"5-7"}
→ 400 REQUEST_VALIDATION  details.fields.shape = "Must be one of: 12, 6-6, 4-4-4, 3-3-3-3, 8-4, 4-8, 9-3, 3-9."
```

`shapeSchema` is `{ type: "string", enum: [...ROW_SHAPE_KEYS] }`, spread from the same constant the
service reads, so the wire refusal and the service refusal can never disagree about which shapes
exist. The error names every allowed value, which is what makes it actionable — the criterion says
"refused naming it" and the answer names the whole list instead, which is more useful.

## AC5 — a presentational property is refused, not ignored

```
POST /admin/entries/{id}/rows  {"shape":"12","background":"red"}
→ 400 REQUEST_VALIDATION  details.fields.background = "Unknown field."
```

`additionalProperties: false` on the body, and that is the whole mechanism. It matters more here
than on an ordinary write: layout carries widths and ordering and nothing else, and a width is
**desktop intent** rather than a pixel — the storefront decides where a `4-4-4` stacks. A row that
accepted `background` would be the first CSS stored server-side, and the second would be argued for
by the first.

Note the direction of the refusal. A body schema that merely **ignored** the unknown key would
satisfy "rejected rather than stored" by the letter and leave an editor believing a colour had been
saved. The scenario asserts the 400, not the absence of the column.

## The cap, and what it is guarding

Fifty rows per entry (`MAX_ROWS_PER_ENTRY`), refused with `layout.too_many_rows`. It is a
pathological-composition guard rather than a product limit, and it matches the block cap so the two
cannot be played off against each other.

## What is already covered elsewhere

`test/integration/layout-rows.test.ts` owns shape-to-column derivation with widths (its AC4) and the
`5-7` refusal at the service (its AC1). `layout-nesting.test.ts` owns `parentBlockId` — nesting at
depth 1, the cap, and the refusal to nest inside a block type that is not a container. This file
asserts the wire contract and does not restate those rules.

## Scenarios

| #   | Given / When                                        | Then                                                                     | Class        |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------ | ------------ |
| 1   | `{"shape":"8-4"}` on an empty composition           | 201; one row, two columns of widths 8 and 4, `sortOrder: 0`              | `happy`      |
| 2   | `{"shape":"3-3-3-3"}` appended after it             | 201; four columns, `sortOrder: 1` — appended, not inserted               | `happy`      |
| 3   | Either create, read back through `GET …/rows`       | the row and its derived columns are persisted with those widths          | `round-trip` |
| 4   | `{"shape":"5-7"}`                                   | 400 `REQUEST_VALIDATION` naming `shape` and enumerating the eight        | `validation` |
| 5   | `{"shape":"12","background":"red"}`                 | 400 `REQUEST_VALIDATION`, `details.fields.background` = "Unknown field." | `validation` |
| 6   | Body with no `shape`                                | 400 `REQUEST_VALIDATION` naming it required                              | `validation` |
| 7   | An id no entry has                                  | 404 `NOT_FOUND`                                                          | `notfound`   |
| 8   | An entry whose type never turned layout on          | 400 naming the switch                                                    | `validation` |
| 9   | No cookie, then a garbage token                     | 401 both times                                                           | `unauth`     |
| 10  | An admin without `content:manage`                   | 403 `FORBIDDEN`                                                          | `forbidden`  |
| 11  | 🔴 An editor acting in A appends a row to B's entry | **should** 404; today 201 and the row is on B's page — `skip`, #966      | `ownership`  |

**Not applicable.** `conflict` — two identical creates are two rows, which is what appending means;
there is no unique key and no idempotency to assert. `list`, `locale`, `pii`, `ratelimit`,
`feature-gate` — `pii` is pinned on the read, which is the endpoint that can carry a person.
