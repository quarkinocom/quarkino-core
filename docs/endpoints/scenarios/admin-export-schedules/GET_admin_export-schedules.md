---
id: GET /admin/export-schedules/
auth: admin
feature: scheduled_exports
test: test/endpoint/admin/export-schedules.test.ts
dependsOn:
  - POST /admin/export-schedules/
settings: []
i18n: n/a
notes: "Narrowed to the exporters the caller may run — a schedule for an export they cannot reach describes a file they cannot reach."
---

# GET /admin/export-schedules/ — scenarios

- **Auth:** admin, any; the list narrows itself · **Test:** `test/endpoint/admin/export-schedules.test.ts`

## The list is the gate, not a filter over an answer already given

This route declares no permission, because a schedule's gate is its **exporter's** — `users.export`
for the customers, `orders.export` for the orders — and a route-level guard can only name one of them.
So an administrator with no relevant grant gets `200` and an empty list rather than a 403: the
schedules are not theirs to know about, and refusing would say there is something to refuse.

Unpaginated for the reason the destination list is: the ceiling is the number of standing instructions
one organisation keeps, and #531's contract is about lists whose size the **caller** controls.

That narrowing is asserted in `test/integration/export-schedules.test.ts`
(`lists only the schedules whose exporter this caller may run`) and is not repeated here.

| #   | Given / When                            | Then                                                    | Class     |
| --- | --------------------------------------- | ------------------------------------------------------- | --------- |
| S14 | no credential                           | 401                                                     | unauth    |
| S15 | `?locale=fa`, `?bogus=1`, `?page=2`     | all accepted — no querystring schema on this route      | contract  |
| S16 | an administrator whose exporters differ | 200 with an empty list rather than a 403                | list      |
| S16 | the owner of the same schedule          | exactly one row, and its twenty-key contract            | happy 200 |
| S17 | another organisation's schedule         | absent here, present for its owner, and a 404 to delete | contract  |

**Not applicable:** `validation` — no body and no declared querystring. `notfound` — the list addresses
no id and an empty result is an empty list. `conflict`, `round-trip` — read-only. `forbidden` — by
design this surface narrows rather than refuses, which is the subject of the two rows above.
`locale`, `ratelimit` as for the create.

**Perf:** pending — the coordinator benches per area after merge.
