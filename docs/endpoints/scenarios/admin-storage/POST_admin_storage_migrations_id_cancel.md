---
id: POST /admin/storage/migrations/{id}/cancel
auth: admin
feature: "—"
test: test/endpoint/admin/storage-migration.test.ts
dependsOn:
  - POST /admin/storage/migrations
settings: []
i18n: en, fa
notes: "Rows already moved stay moved."
---

# POST /admin/storage/migrations/{id}/cancel — scenarios

- **Auth:** admin holding `storage:migrate`, acting for the instance · **Test:** `test/endpoint/admin/storage-migration.test.ts`

Asks a queued or running migration to stop; the worker checks before every row.

| #   | Given / When                                                                                    | Then                                                                    | Class      |
| --- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------- |
| M9  | a queued migration                                                                              | 200 `cancelRequested: true`; the job ends `CANCELLED` and moves nothing | happy      |
| M9  | a cancel that arrives while the first of two rows is copied                                     | the first row moves, the second stays; `CANCELLED`                      | round-trip |
| M9  | a finished migration                                                                            | 409 `storage.migration_not_running`                                     | conflict   |
| M9  | an unknown id                                                                                   | 404 `storage.migration_not_found`                                       | notfound   |
| M9  | a cancel asked twice                                                                            | the second is 409: the migration is no longer running                   | validation |
| M1  | no credential                                                                                   | 401                                                                     | unauth     |
| M1  | an operator of a company (not the instance) holding the capability                              | 403 `storage.instance_only`                                             | forbidden  |
| M1  | an operator of a company (not the instance) holding the capability, for a migration that exists | 403 `storage.instance_only`                                             | ownership  |

**Not applicable:** none.

**Round-trip:** M9 reads the migration and the rows after the job ran.

**Perf:** pending — the coordinator benches per area after merge.
