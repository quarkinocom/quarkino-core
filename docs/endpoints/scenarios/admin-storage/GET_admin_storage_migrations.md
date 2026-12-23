---
id: GET /admin/storage/migrations
auth: admin
feature: "—"
test: test/endpoint/admin/storage-migration.test.ts
dependsOn:
  - POST /admin/storage/migrations
settings: []
i18n: en, fa
notes: "Not cached: progress changes while it is read."
---

# GET /admin/storage/migrations — scenarios

- **Auth:** admin holding `storage:status` (or `storage:migrate`), acting for the instance · **Test:** `test/endpoint/admin/storage-migration.test.ts`

Every migration and dry run, newest first, by cursor, with its progress counters.

| #   | Given / When                                                       | Then                                                            | Class     |
| --- | ------------------------------------------------------------------ | --------------------------------------------------------------- | --------- |
| L1  | two dry runs                                                       | 200; the newest first; `limit=1` answers one and a `nextCursor` | happy     |
| L1  | the `nextCursor` sent back                                         | the older one                                                   | list      |
| M1  | no credential                                                      | 401                                                             | unauth    |
| M1  | an operator of a company (not the instance) holding the capability | 403 `storage.instance_only`                                     | forbidden |

**Not applicable:** `notfound`: a list is never 404.

**Round-trip:** L1 reads the page the cursor names.

**Perf:** pending — the coordinator benches per area after merge.
