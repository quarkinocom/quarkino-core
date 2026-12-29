---
id: PATCH /admin/storage/locations/{name}
auth: admin
feature: "—"
test: test/endpoint/admin/storage.test.ts
dependsOn:
  - POST /admin/storage/locations
settings: []
i18n: en, fa
notes: "Optimistic: the revision the change was made against."
---

# PATCH /admin/storage/locations/{name} — scenarios

- **Auth:** admin holding `storage:configure`, acting for the instance · **Test:** `test/endpoint/admin/storage.test.ts`

Changes a location. The endpoint and bucket of a location that holds objects do not change, a
location that holds or receives private files is not declared public, and the credential moves as
a pair.

| #   | Given / When                                                                                       | Then                                                              | Class      |
| --- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------- |
| S3  | a region change at revision 1                                                                      | 200; revision 2                                                   | happy      |
| S3  | a second change at revision 1                                                                      | 409 `common.changed_since_read`                                   | validation |
| S3  | a new bucket while an asset lives there                                                            | 409 `storage.location_holds_objects`                              | validation |
| S3  | an access key id without its secret                                                                | 400 `storage.credentials_pair`                                    | validation |
| S5  | `isPublicBucket: true` with a private asset there                                                  | 409 `storage.location_receives_private_files`                     | validation |
| S3  | a rotated credential                                                                               | 200; the audit row holds fingerprints, not the secret             | round-trip |
| S1  | no credential                                                                                      | 401                                                               | unauth     |
| S1  | an operator of a company (not the instance) holding the capability                                 | 403                                                               | forbidden  |
| S6  | an unknown name                                                                                    | 404 `storage.location_not_found`                                  | notfound   |
| S6b | another bucket or endpoint, or declared public, while a migration that is not over names it (#339) | 409 `storage.location_in_migration` (#358); another region is 200 | conflict   |
| S5b | 🔴 declared public while an export is stored there, or while it is the mirror                      | 409 `storage.location_receives_private_files`                     | conflict   |

**Not applicable:** `pii`: none held.

**Round-trip:** S3 reads the revision and the audit row back.

**Perf:** pending — the coordinator benches per area after merge.
