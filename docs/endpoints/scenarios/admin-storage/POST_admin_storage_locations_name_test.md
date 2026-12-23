---
id: POST /admin/storage/locations/{name}/test
auth: admin
feature: "—"
test: test/endpoint/admin/storage.test.ts
dependsOn: []
settings: []
i18n: en, fa
notes: "200 whether or not the store answered: read `ok`."
---

# POST /admin/storage/locations/{name}/test — scenarios

- **Auth:** admin holding `storage:configure`, acting for the instance · **Test:** `test/endpoint/admin/storage.test.ts`

Writes, looks up and deletes a canary object at any configured location, and says which step
failed and what the store answered.

| #   | Given / When                                                       | Then                                                                         | Class      |
| --- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ---------- |
| S7  | the disk                                                           | 200 `ok: true`, three steps ok                                               | happy      |
| S7  | a store that refuses the write                                     | 200 `ok: false`; `put.error` names `AccessDenied (403)`; later steps not run | validation |
| S7  | both tests                                                         | two audit rows, `failedAt` null then `put`                                   | round-trip |
| S7  | an unknown name                                                    | 404 `storage.location_not_found`                                             | notfound   |
| S7  | a failing store                                                    | 200 with the failed step, never 409: a test that ran is an answer            | conflict   |
| S1  | no credential                                                      | 401                                                                          | unauth     |
| S1  | an operator of a company (not the instance) holding the capability | 403                                                                          | forbidden  |

**Not applicable:** `pii`: the store's own error text only, never a credential.

**Round-trip:** S7 reads the audit rows back.

**Perf:** pending — the coordinator benches per area after merge.
