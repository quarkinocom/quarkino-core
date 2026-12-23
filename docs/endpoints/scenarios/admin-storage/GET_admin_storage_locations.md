---
id: GET /admin/storage/locations
auth: admin
feature: "—"
test: test/endpoint/admin/storage.test.ts
dependsOn:
  - POST /admin/storage/locations
settings: []
i18n: en, fa
notes: "Never a credential: a fingerprint of the access key id."
---

# GET /admin/storage/locations — scenarios

- **Auth:** admin holding `storage:status`, acting for the instance · **Test:** `test/endpoint/admin/storage.test.ts`

The locations configured in the panel. A location of the same name in the environment is
replaced by the panel's; the environment's own are listed by the status read.

| #   | Given / When                                                       | Then                                                              | Class     |
| --- | ------------------------------------------------------------------ | ----------------------------------------------------------------- | --------- |
| S2  | one location created                                               | 200; the list names it; the body does not contain the secret      | happy     |
| S1  | no credential                                                      | 401                                                               | unauth    |
| S1  | an operator of a company (not the instance) holding the capability | 403 `storage.instance_only`                                       | forbidden |
| S2  | several locations                                                  | unpaginated, ordered by name: the ceiling is the number of stores | list      |

**Not applicable:** `validation`, `notfound`: no input. `pii`: this read does not select the credential at all.

**Round-trip:** S2 reads back the row the create wrote.

**Perf:** pending — the coordinator benches per area after merge.
