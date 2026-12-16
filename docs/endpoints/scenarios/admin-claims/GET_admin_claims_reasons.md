---
id: GET /admin/claims/reasons
auth: admin
feature: "—"
permission: claims.list
test: test/endpoint/admin/claim-reasons.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Every reason with its rules, the switched-off ones among them."
---

# GET /admin/claims/reasons — scenarios

- **Auth:** admin · **Permission:** `claims.list`
- **Test:** `test/endpoint/admin/claim-reasons.test.ts`

What the claims screen filters by and the settings screen edits (D6 of #1470). The customer's own list shows the active ones, and not the rules that are the shop's business.

| #   | Given / When                               | Then                                                 | Class     |
| --- | ------------------------------------------ | ---------------------------------------------------- | --------- |
| S1  | the shipped five and one switched off      | 200; all of them in their order, each with its rules | happy 200 |
| S2  | a guest; an operator without `claims.list` | 401; 403                                             | 🔒 authz  |

**Not applicable:** `validation` (no input), `list` (a handful, whole), `ownership` (the instance's), `conflict`.
