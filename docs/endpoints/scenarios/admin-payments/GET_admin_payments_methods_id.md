---
id: GET /admin/payments/methods/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/payments.test.ts
dependsOn:
  - POST /admin/payments/methods
settings: []
i18n: error messages only
notes: "The detail surface AC1 names. `credentialFields` is the whole of what a reader gets about the credential."
perf:
  notBenchable: "single read by id"
---

# GET /admin/payments/methods/{id} — scenarios

- **Auth:** admin · **Permission:** `payments.view`
- **Depends on:** `POST /admin/payments/methods`
- **Test:** `test/endpoint/admin/payments.test.ts`

## What a reader is told about a secret

`credentialFields` is `Object.keys(creds)` — the names, never the values. That is the whole contract:
an operator can see that a `secretKey` is configured and cannot see it, which is what lets a panel
render "configured" beside a field without a reveal path existing at all.

## Scenarios

| #   | Class  | Scenario                         | Expect                            |
| --- | ------ | -------------------------------- | --------------------------------- |
| 1   | 200    | read one                         | `credentialFields: ["secretKey"]` |
| 2   | 200 🔴 | no credential reaches the detail | asserted by the shared walk       |
| 3   | 404    | an id that does not exist        | 404                               |
| 4   | 401    | no cookie                        | 401                               |
