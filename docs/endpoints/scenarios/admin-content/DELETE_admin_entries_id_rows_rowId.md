---
id: DELETE /admin/entries/{id}/rows/{rowId}
auth: admin
feature: "—"
test: test/endpoint/admin/entry-layout.test.ts
dependsOn:
  - GET /admin/entries/{id}/rows
settings: []
i18n: n/a
notes: "AC4 — refuse, then force. The database cascade makes an orphan block impossible whatever the service does; what the service decides is whether the cascade is allowed to RUN."
---

# DELETE /admin/entries/{id}/rows/{rowId} — scenarios

- **Auth:** admin · **Permission:** `content_types.destroy` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}/rows`
- **Test:** `test/endpoint/admin/entry-layout.test.ts`

## Two guarantees, at two different layers, and only one of them is this endpoint's

The service's own comment draws the line:

> The database cascades a row's columns and their blocks, so an orphan block is impossible whatever
> this function does. What it decides is whether the cascade is allowed to RUN.

So AC4's two halves live in different places. _"Refused without force"_ is the service. _"The
cascade leaves no orphan"_ is a foreign key, and no amount of service code could break it. That
matters for how the scenarios are written and for which sabotage would prove them: removing the
`force` check reddens the refusal scenario and leaves the orphan scenario green, because the orphan
scenario is not testing the service at all.

The orphan assertion is still worth making, and it is made by a **direct query** for blocks whose
column no longer exists rather than by reading the composition back — a composition read cannot show
an orphan, because it walks rows and an orphan is by definition not under one. Asserting the absence
of something through the view that structurally cannot display it is the shape that produces a
guarantee nobody has tested.

## The refusal names the count

```
DELETE /admin/entries/{id}/rows/{rowId}
→ 400 BAD_REQUEST  layout.row_not_empty  { rowId, blocks: 2 }

DELETE /admin/entries/{id}/rows/{rowId}?force=true
→ 204
```

Same shape as the media asset delete two bundles over (#935's surface) and as the reshape next door:
say how much would be lost, then let the caller confirm. `force` defaults to `false` in the
querystring schema, so omitting it is the safe direction rather than an undefined one.

## 204, and what that costs the round-trip

The success answer has no body, so the only proof the delete happened is a read afterwards. Every
delete scenario therefore reads the composition back and queries the block table directly; a 204 on
its own is exactly the "a 2xx is not proof" case the bundle's risk note names.

## What is already covered elsewhere

`test/integration/layout-rows.test.ts` owns the service-level refusal without confirmation.
`layout-nesting.test.ts` AC3 owns the harder cascade — a **container block** deleted takes its
nested rows with it and leaves no orphan. This file owns the wire contract, the force path and the
direct orphan query at the row level.

## Scenarios

| #   | Given / When                                                                   | Then                                                              | Class        |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ------------ |
| 1   | An empty row deleted with no `force`                                           | 204; the row is gone from the composition                         | `happy`      |
| 2   | A row holding two blocks, no `force`                                           | 400 `BAD_REQUEST` naming the row and `2`                          | `validation` |
| 3   | The composition after that refusal                                             | unchanged — the row and both blocks are still there               | `round-trip` |
| 4   | The same row with `?force=true`                                                | 204                                                               | `happy`      |
| 5   | 🔴 After the forced delete, a direct query for blocks with no surviving column | none — asserted against the block table, not the composition read | `round-trip` |
| 6   | `?force=banana`                                                                | 400 `REQUEST_VALIDATION` naming `force`                           | `validation` |
| 7   | `?nope=1`                                                                      | 400 `REQUEST_VALIDATION`, "Unknown field."                        | `validation` |
| 8   | A `rowId` belonging to a different entry, and an unknown row id                | 404 both times                                                    | `notfound`   |
| 9   | An unknown entry id                                                            | 404                                                               | `notfound`   |
| 10  | An entry whose type never turned layout on                                     | 400 naming the switch                                             | `validation` |
| 11  | No cookie, then a garbage token                                                | 401 both times                                                    | `unauth`     |
| 12  | An admin without `content:manage`                                              | 403 `FORBIDDEN`                                                   | `forbidden`  |
| 13  | Deleting the same row twice                                                    | 404 the second time — gone is gone, not a silent 204              | `conflict`   |
| 14  | 🔴 An editor acting in A deletes a row of B's entry                            | **should** 404; today 204 and B's content is gone — `skip`, #966  | `ownership`  |

**Not applicable.** `list`, `locale`, `pii`, `ratelimit`, `feature-gate`.
