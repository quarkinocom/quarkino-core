---
id: PUT /admin/storage/private-location
auth: admin
feature: "—"
test: test/endpoint/admin/storage.test.ts
dependsOn:
  - POST /admin/storage/locations
settings: []
i18n: en, fa
notes: "Moves nothing: every row keeps where it was written."
---

# PUT /admin/storage/private-location — scenarios

- **Auth:** admin holding `storage:configure`, acting for the instance · **Test:** `test/endpoint/admin/storage.test.ts`

Chooses where private uploads with no target, and every generated document, are written. Null
follows the active location. A public location is never the private one.

| #   | Given / When                                                       | Then                                                                                  | Class      |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------- |
| S8  | a private location                                                 | 200 with the status read; `privateLocationSet`; the runtime sends private files there | happy      |
| S8  | a public location                                                  | 409 `storage.private_location_public`                                                 | validation |
| S8  | after the change                                                   | the audit row names from and to                                                       | round-trip |
| S1  | no credential                                                      | 401                                                                                   | unauth     |
| S1  | an operator of a company (not the instance) holding the capability | 403 `storage.instance_only`                                                           | forbidden  |

**Not applicable:** `notfound`: an unknown name is 404, the same check as the test route.

**Round-trip:** S8 reads the runtime and the audit row.

**Perf:** pending — the coordinator benches per area after merge.
