---
id: DELETE /admin/claims/reasons/{key}
auth: admin
feature: "—"
permission: claims.config
test: test/endpoint/admin/claim-reasons.test.ts
dependsOn:
  - POST /admin/claims/reasons
settings: []
i18n: n/a
notes: "A shipped reason, and one a claim names, are switched off instead."
---

# DELETE /admin/claims/reasons/{key} — scenarios

- **Auth:** admin · **Permission:** `claims.config`
- **Test:** `test/endpoint/admin/claim-reasons.test.ts`

Deletes a reason nobody used (D6 of #1470). A claim must keep saying why it was raised, and a shipped reason would be back at the next upgrade.

| #   | Given / When                                  | Then                                                   | Class     |
| --- | --------------------------------------------- | ------------------------------------------------------ | --------- |
| S1  | an operator's reason no claim names           | 204; it is gone; audited with what it was              | happy 204 |
| S2  | one a claim names                             | 409 `claim.reason_in_use`; it stands                   | conflict  |
| S3  | one the core ships                            | 409 `claim.reason_system`; it stands                   | conflict  |
| S4  | a key there is none of                        | 404                                                    | notfound  |
| S5  | a guest; an operator with `claims:manage`     | 401; 403                                               | 🔒 authz  |
| S9  | 🔴 an operator acting in another organisation | 403 `claim.reasons_are_the_instances`, nothing written | forbidden |

**Not applicable:** `validation`, `ownership` (the instance's).
