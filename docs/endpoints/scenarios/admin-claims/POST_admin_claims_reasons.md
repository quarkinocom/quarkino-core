---
id: POST /admin/claims/reasons
auth: admin
feature: "—"
permission: claims.config
test: test/endpoint/admin/claim-reasons.test.ts
dependsOn:
  - GET /admin/claims/reasons
settings: []
i18n: n/a
notes: "The key is for good: claims are filed under it."
---

# POST /admin/claims/reasons — scenarios

- **Auth:** admin · **Permission:** `claims.config`
- **Test:** `test/endpoint/admin/claim-reasons.test.ts`

Adds a reason (D6 of #1470). The shop's configuration, so `settings:manage`, not `claims:manage`.

| #   | Given / When                                  | Then                                                                         | Class      |
| --- | --------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| S1  | a key and a name, then the rules              | 201 with the defaults for what was left out; a customer may pick it; audited | happy 201  |
| S2  | a key that is taken                           | 409 `claim.reason_key_taken`                                                 | conflict   |
| S3  | a key with a capital or a dash                | 422 naming `key`                                                             | validation |
| S4  | a negative deadline; an unknown field         | 400; 400                                                                     | validation |
| S5  | a guest; an operator with `claims:manage`     | 401; 403                                                                     | 🔒 authz   |
| S9  | 🔴 an operator acting in another organisation | 403 `claim.reasons_are_the_instances`, nothing written                       | forbidden  |

**Not applicable:** `notfound`, `ownership` (the instance's).
