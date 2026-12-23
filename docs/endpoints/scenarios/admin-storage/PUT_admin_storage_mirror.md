---
id: PUT /admin/storage/mirror
auth: admin
feature: "—"
test: test/endpoint/admin/storage-migration.test.ts
dependsOn:
  - POST /admin/storage/locations
settings: []
i18n: en, fa
notes: "Moves nothing."
---

# PUT /admin/storage/mirror — scenarios

- **Auth:** admin holding `storage:configure`, acting for the instance · **Test:** `test/endpoint/admin/storage-migration.test.ts`

Chooses the mirror location for a migration's window (#158 B); null turns it off. Every write and delete is repeated there; a mirror that refuses is counted
(`quarkino_storage_mirror_failures_total`) and never fails the write. Never a public location.

| #   | Given / When                                                       | Then                                                                                                 | Class      |
| --- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ---------- |
| M11 | a configured location other than the active one                    | 200 with the status read; the runtime knows it                                                       | happy      |
| M11 | an unknown name; the active location; a public location            | 404 `storage.location_not_found`; 409 `storage.window_location_invalid`; 409 `storage.mirror_public` | validation |
| M11 | after the change                                                   | the audit row names from and to                                                                      | round-trip |
| M1  | no credential                                                      | 401                                                                                                  | unauth     |
| M1  | an operator of a company (not the instance) holding the capability | 403 `storage.instance_only`                                                                          | forbidden  |

**Not applicable:** `notfound`: an unknown name is the validation row.

**Round-trip:** M11 reads the runtime, the status read and the audit row.

**Perf:** pending — the coordinator benches per area after merge.
