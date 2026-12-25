---
id: POST /admin/storage/migrations/{id}/delete-source
auth: admin
feature: "—"
test: test/endpoint/admin/storage-migration.test.ts
dependsOn:
  - POST /admin/storage/migrations
settings: []
i18n: en, fa
notes: "The one storage action that deletes files wholesale: storage.destroy."
---

# POST /admin/storage/migrations/{id}/delete-source — scenarios

- **Auth:** admin holding `storage:migrate` (`storage.destroy`), acting for the instance · **Test:** `test/endpoint/admin/storage-migration.test.ts`

The separate, explicit step after a migration that ended, whatever way (`COMPLETED`, `FAILED` or
`CANCELLED`): removes at the source only the keys the migration
copied or found present, where no row at the source still names the key and the target still
holds it.

| #   | Given / When                                                                     | Then                                                                   | Class      |
| --- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------- |
| M10 | a completed migration, nothing pointing at the source                            | 202; the job removes the keys no row names and the target holds        | happy      |
| M10 | a key a row written to the source since still names; a key missing at the target | both kept; the audit row counts `deleted` and `kept`                   | round-trip |
| M10 | a dry run                                                                        | 409 `storage.migration_not_completed`                                  | validation |
| M10 | the source is still the active location                                          | 409 `storage.source_in_use`, naming what points at it; nothing removed | conflict   |
| M10 | asked a second time                                                              | 409 `storage.source_deletion_requested`                                | conflict   |
| M10 | an unknown id                                                                    | 404 `storage.migration_not_found`                                      | notfound   |
| M1  | no credential                                                                    | 401                                                                    | unauth     |
| M10 | an operator holding `storage:status` and `storage:configure` only                | 403                                                                    | forbidden  |
| M1  | an operator of a company (not the instance) holding the capability               | 403 `storage.instance_only`                                            | ownership  |

**Not applicable:** none.

**Round-trip:** M10 reads both stores, the migration's counts and the audit row after the job ran.

**Perf:** pending — the coordinator benches per area after merge.

## In the reader's language (#221)

The 409 `storage.migration_not_completed` has a message of its own, which names the migration's status in the reader's words (`storage.migration_status.*`); it answered the fallback text.
