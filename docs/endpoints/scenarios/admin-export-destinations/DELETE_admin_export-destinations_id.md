---
id: DELETE /admin/export-destinations/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/export-destinations.test.ts
dependsOn:
  - GET /admin/export-destinations/{id}
settings: []
i18n: n/a
notes: "The foreign key would refuse it too — with no schedule named in the message and nothing an operator could act on."
---

# DELETE /admin/export-destinations/{id} — scenarios

- **Auth:** admin holding `settings:manage` · **Test:** `test/endpoint/admin/export-destinations.test.ts`

## Refused with the number named, not with a constraint violation

`ExportSchedule.destinationId` is `onDelete: Restrict`, so the database would refuse this anyway. It
would refuse it as a foreign-key violation: a 500, or a 400 whose message names a constraint, with no
schedule in it and nothing an operator could go and do.

So the service counts first and refuses with the count. `S16` asserts **the number** rather than just
the refusal — two schedules pointing here produce a message containing `2` — and then asserts the row
is still present, because a refusal that deleted anyway would leave the schedules firing into nothing.

Its second half is the positive one: detach the schedules and the same request succeeds with a 204 and
an empty body, and the row is gone. Without it the scenario is equally consistent with "this endpoint
never deletes anything".

## The foreign id, again as a 404 that is also a refusal

`S17` asserts that a destination belonging to another organisation answers 404 **and is still there
afterwards**. The 404 alone would be satisfied by a delete that succeeded and then reported nothing
found.

| #   | Given / When                                         | Then                                          | Class      |
| --- | ---------------------------------------------------- | --------------------------------------------- | ---------- |
| S16 | two schedules still delivering here                  | 400 naming `2`; the destination still present | conflict   |
| S16 | the same destination once the schedules are detached | 204 with an empty body; the row gone          | round-trip |
| S17 | a foreign id, then an invented id                    | 404 both; the foreign row still present       | notfound   |
| S18 | no credential                                        | 401                                           | unauth     |
| S19 | an operator holding `content:manage`                 | 403, and the row survives                     | forbidden  |

**Not applicable:** `validation` — no body; the only input is the path parameter. `locale`, `list`,
`ratelimit`, `ownership` as for the create. `pii` — a 204 has no body, and the refusal carries only a
count.

**Round-trip:** both halves of `S16` and `S17` read `export_destinations` back.

**Perf:** pending — the coordinator benches per area after merge.
