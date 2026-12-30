---
id: DELETE /admin/storage/locations/{name}
auth: admin
feature: "—"
test: test/endpoint/admin/storage.test.ts
dependsOn:
  - POST /admin/storage/locations
settings: []
i18n: en, fa
notes: "Refused while anything points at it or lives in it."
---

# DELETE /admin/storage/locations/{name} — scenarios

- **Auth:** admin holding `storage:configure`, acting for the instance · **Test:** `test/endpoint/admin/storage.test.ts`

Removes a location nothing uses. Refused while an upload rule or the storage state points at it,
and while any stored object's row names it.

| #   | Given / When                                                                  | Then                                                                                       | Class      |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------- |
| S6  | nothing points at it and nothing lives there                                  | 204; the runtime forgets it; audited                                                       | happy      |
| S6  | an upload rule targets it; then an asset lives there                          | 409 `storage.location_in_use`; then 409 `storage.location_holds_objects`                   | validation |
| S6  | after the delete                                                              | the runtime no longer has it                                                               | round-trip |
| S6  | one of the `formerMirrors`, configured or not; then with `?forgetCopies=true` | 409 `storage.location_keeps_copies`; 204, off `formerMirrors`, audited with `owedRemovals` | conflict   |
| S1  | no credential                                                                 | 401                                                                                        | unauth     |
| S1  | an operator of a company (not the instance) holding the capability            | 403                                                                                        | forbidden  |
| S6  | an unknown name                                                               | 404 `storage.location_not_found`                                                           | notfound   |
| S6b | a migration that is queued, running or clearing its source names it (#339)    | 409 `storage.location_in_migration` (#358); 204 once it is over                            | conflict   |

**Not applicable:** `pii`: a 204 has no body.

**Round-trip:** S6 reads the runtime after the delete.

**Perf:** pending — the coordinator benches per area after merge.
