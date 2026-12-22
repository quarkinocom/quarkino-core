---
id: POST /admin/storage/locations
auth: admin
feature: "—"
test: test/endpoint/admin/storage.test.ts
dependsOn: []
settings: []
i18n: en, fa
notes: "The credential is sealed on arrival; the audit row carries its fingerprint only."
---

# POST /admin/storage/locations — scenarios

- **Auth:** admin holding `storage:configure`, acting for the instance · **Test:** `test/endpoint/admin/storage.test.ts`

Configures an S3-compatible location. A name objects already live at may be configured here only
with the endpoint and bucket the environment gives it: their rows say the objects are there.

| #   | Given / When                                                                                                  | Then                                                                               | Class      |
| --- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------- |
| S2  | a valid location                                                                                              | 201; the secret is not in the response, the row or the audit; the runtime knows it | happy      |
| S2  | `local`, `Bad-Name`, `ftp://`, a URL with credentials, `169.254.169.254`                                      | 400 `storage.location_name_invalid` or `storage.endpoint_invalid`                  | validation |
| S2  | the same name twice                                                                                           | 409 `storage.location_name_taken`                                                  | conflict   |
| S3  | `s3` with assets recorded there and another bucket; then the environment's bucket                             | 409 `storage.location_holds_objects`; then 201                                     | conflict   |
| S2  | after the create                                                                                              | `GET /admin/storage/locations` names it                                            | round-trip |
| S1  | no credential                                                                                                 | 401                                                                                | unauth     |
| S1  | an operator holding `storage:status` only; an operator of a company (not the instance) holding the capability | 403                                                                                | forbidden  |

**Not applicable:** `notfound`: no path parameter. `pii`: none held; the secret is never returned.

**Round-trip:** S2 reads the list and the runtime after the create.

**Perf:** pending — the coordinator benches per area after merge.
