---
id: GET /admin/storage/migrations/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/storage-migration.test.ts
dependsOn:
  - POST /admin/storage/migrations
settings: []
i18n: en, fa
notes: "The panel polls it while a migration runs."
---

# GET /admin/storage/migrations/{id} — scenarios

- **Auth:** admin holding `storage:status` (or `storage:migrate`), acting for the instance · **Test:** `test/endpoint/admin/storage-migration.test.ts`

One migration: rows found, moved, taken again and failed; objects and bytes copied (`bytesCopied`, a
decimal string); per kind for a dry run; and the source deletion step.

| #   | Given / When                                                                                    | Then                                                                        | Class     |
| --- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------- |
| L1  | a dry run's id                                                                                  | 200 with `dryRun: true`, `bytesCopied: \"0\"`                               | happy     |
| L1  | an unknown id                                                                                   | 404 `storage.migration_not_found`                                           | notfound  |
| M1  | no credential                                                                                   | 401                                                                         | unauth    |
| M1  | an operator of a company (not the instance) holding the capability                              | 403 `storage.instance_only`                                                 | forbidden |
| M1  | an operator of a company (not the instance) holding the capability, for a migration that exists | 403 `storage.instance_only`: a migration is the instance's, not a company's | ownership |
| M8  | one that activated, then failed its last sweep                                                  | 200, `FAILED`, and `activated` names what it switched                       | happy     |

**Not applicable:** `validation`: the id is an opaque string.

**Round-trip:** L1 reads it after the job ran, and the status read shows the latest one.

**Perf:** pending — the coordinator benches per area after merge.
