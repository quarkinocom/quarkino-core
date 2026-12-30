---
id: GET /me/payments/
auth: user
feature: payments
test: test/endpoint/payments/pay.test.ts
dependsOn:
  - POST /me/payments/
settings: []
i18n: n/a
notes: "The caller's own payments, by cursor, newest first. A guest's payments belong to no account and are never listed."
---

# GET /me/payments/ — scenarios

- **Auth:** user · **Feature:** `payments`
- **Test:** `test/endpoint/payments/pay.test.ts`

| #   | Given / When                                           | Then                                                                   | Class               |
| --- | ------------------------------------------------------ | ---------------------------------------------------------------------- | ------------------- |
| S1  | two people with payments                               | the caller's, newest first; never the other person's                   | happy + ownership   |
| S2  | `limit`, then the cursor; `status`; `kind`; no match   | pages without overlap; narrowed; the empty set                         | list                |
| S3  | an unknown status; a malformed cursor; no session      | 400; 400; 401                                                          | validation + unauth |
| S5  | attempts that ended without paying, one open, one paid | each its `failure`, as the single read says it; null for open and paid | happy + locale      |
| S4  | the `payments` feature off                             | 404                                                                    | feature-gate        |

**Not applicable:** `forbidden` (there is nobody else's list to ask for), `round-trip` (a read).
