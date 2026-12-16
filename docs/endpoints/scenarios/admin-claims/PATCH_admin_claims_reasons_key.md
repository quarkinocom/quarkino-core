---
id: PATCH /admin/claims/reasons/{key}
auth: admin
feature: "—"
permission: claims.config
test: test/endpoint/admin/claim-reasons.test.ts
dependsOn:
  - GET /admin/claims/reasons
settings: []
i18n: n/a
notes: "Rules are the operator's: a reference-data sync does not put them back."
---

# PATCH /admin/claims/reasons/{key} — scenarios

- **Auth:** admin · **Permission:** `claims.config`
- **Test:** `test/endpoint/admin/claim-reasons.test.ts`

Changes a reason's name or rules (D6 of #1470). A claim keeps the deadline it was raised under; the other rules are read when it is worked. What an operator set is not put back by an upgrade's sync.

| #   | Given / When                                  | Then                                                                     | Class      |
| --- | --------------------------------------------- | ------------------------------------------------------------------------ | ---------- |
| S1  | a shipped reason's deadline and name          | 200; `nameKey` is null; audited with both sides                          | happy 200  |
| S2  | S1, then the reference-data sync              | the operator's deadline and name stand                                   | round-trip |
| S3  | `isActive: false`                             | the customer's list is without it; a claim that names it reads as before | round-trip |
| S4  | a key there is none of                        | 404 `claim.reason_not_found`                                             | notfound   |
| S5  | an empty body; `key` in the body              | 400; 400                                                                 | validation |
| S6  | a guest; an operator with `claims:manage`     | 401; 403                                                                 | 🔒 authz   |
| S9  | 🔴 an operator acting in another organisation | 403 `claim.reasons_are_the_instances`, nothing written                   | forbidden  |

**Not applicable:** `conflict`, `ownership` (the instance's).
