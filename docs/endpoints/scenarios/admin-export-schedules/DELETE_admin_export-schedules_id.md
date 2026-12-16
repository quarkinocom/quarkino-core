---
id: DELETE /admin/export-schedules/{id}
auth: admin
feature: scheduled_exports
test: test/endpoint/admin/export-schedules.test.ts
dependsOn:
  - GET /admin/export-schedules/{id}
settings: []
i18n: n/a
notes: "Files already delivered are unaffected — they are at the far end, and this endpoint has never been able to reach them."
---

# DELETE /admin/export-schedules/{id} — scenarios

- **Auth:** admin holding the exporter's own grant · **Test:** `test/endpoint/admin/export-schedules.test.ts`

## What goes, and what cannot

The schedule and its firing history. **Not** the files: they are objects in somebody else's bucket and
this endpoint has never had a way to reach them, which is worth stating because "delete the schedule"
reads to an operator like "stop the disclosure" and it only stops the future half.

The runs cascade. `S11` asserts that rather than assuming it, because a history row pointing at a
schedule nobody can read is a row that outlives the only thing that explained it — and the cascade is
a schema property that no code in the service mentions.

A second delete is a 404, which is what makes the first one a removal rather than a no-op.

| #   | Given / When                      | Then                                                       | Class      |
| --- | --------------------------------- | ---------------------------------------------------------- | ---------- |
| S11 | a schedule with one delivered run | 204 with an empty body; the schedule and the run both gone | round-trip |
| S11 | the same id again                 | 404                                                        | notfound   |
| S14 | no credential                     | 401, and the schedule survives                             | unauth     |

**Not applicable:** `validation` — no body; the only input is the path parameter. `conflict` — nothing
blocks a deletion here, unlike a destination a schedule still points at. `pii` — a 204 has no body.
`forbidden`, `locale`, `list`, `ratelimit` as for the create.

**Perf:** pending — the coordinator benches per area after merge.
