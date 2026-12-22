---
id: POST /admin/storage/migrations
auth: admin
feature: "—"
test: test/endpoint/admin/storage-migration.test.ts
dependsOn: []
settings: []
i18n: en, fa
notes: "Queues a job; the source is never deleted here."
---

# POST /admin/storage/migrations — scenarios

- **Auth:** admin holding `storage:migrate`, acting for the instance · **Test:** `test/endpoint/admin/storage-migration.test.ts`

Asks the worker to move every stored file whose row names `source` to `target` (#158 C, ADR
D-010). Each object is copied, read back and compared by SHA-256 before its row moves; a row that
changes meanwhile is taken again. `dryRun` counts per kind; `activate` makes the target the active
location once nothing is left, after a last sweep.

| #   | Given / When                                                                                                                          | Then                                                                                        | Class      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------- |
| M3  | a migration of an image with two renditions                                                                                           | 202; the job copies three objects, verified, and moves the row; the source keeps its copies | happy      |
| M2  | `dryRun: true`                                                                                                                        | the per-kind counts; the stores and the rows are unchanged                                  | happy      |
| M6  | an unknown location                                                                                                                   | 404 `storage.location_not_found`                                                            | validation |
| M6  | two names for one store; a public target while the source holds private files                                                         | 409 `storage.migration_same_store` / `storage.migration_private_to_public`                  | validation |
| M6  | a second migration while one is queued                                                                                                | 409 `storage.migration_in_progress` (a partial unique index)                                | conflict   |
| M4  | a different object already at the target under the key                                                                                | the row fails and stays; the object is not overwritten                                      | conflict   |
| M5  | the row changes, or is deleted, between its copy and its move (a rendezvous)                                                          | not moved by that pass; its copies are removed; the next pass takes it                      | conflict   |
| M7  | the job dies half way and is taken again                                                                                              | it finishes; every row moved once                                                           | round-trip |
| M8  | `activate: true`, and a row written to the source while every process reloads                                                         | the target is active, private and the rules' target; the late row is swept                  | round-trip |
| M1  | no credential                                                                                                                         | 401                                                                                         | unauth     |
| M1  | an operator holding only `storage:status` and `storage:configure`; an operator of a company (not the instance) holding the capability | 403; 403 `storage.instance_only`                                                            | forbidden  |

**Not applicable:** `notfound`: there is no resource in the path; an unknown location is the validation row.

**Round-trip:** M3 reads the rows, both stores, the items (each with a SHA-256) and the audit row of the end.

**Perf:** pending — the coordinator benches per area after merge.
