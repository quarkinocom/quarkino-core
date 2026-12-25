---
id: PATCH /admin/payments/methods/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/payments.test.ts
dependsOn:
  - POST /admin/payments/methods
settings: []
i18n: error messages only
notes: "Rotating a credential is a PATCH. The new value is not echoed either — the write path has the same obligation as the create path. ✅ #906: a credential-shaped key in the plaintext `settings` is refused here too."
perf:
  notBenchable: "single update, plus a secret-box write when credentials change"
---

# PATCH /admin/payments/methods/{id} — scenarios

- **Auth:** admin · **Permission:** `payments.edit`
- **Depends on:** `POST /admin/payments/methods`
- **Test:** `test/endpoint/admin/payments.test.ts`

## Rotation is the case a create-only check misses

AC1 is usually read as a statement about registration. The credential is also written **here**, every
time it is rotated, and a masking bug on this response would leak the value an operator just typed —
on the one request where it is certainly fresh and certainly valid.

So the rotation response gets both checks: the shared walk, and the literal, which is meaningful here
in a way it is not on create, because the response is being built from the request body rather than
from the stored row.

## Scenarios

| #   | Class  | Scenario                           | Expect                                                                                         |
| --- | ------ | ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1   | 200    | edit a field                       | 200, and the detail reads back changed                                                         |
| 2   | 200 🔴 | rotate the credential              | 200, and the new value appears nowhere in the response                                         |
| 2b  | 422 ✅ | a credential-shaped `settings` key | 422; the stored blob is untouched — **#906**, and a create guard says nothing about the update |
| 3   | 404    | an id that does not exist          | 404                                                                                            |
| 4   | 401    | no cookie                          | 401                                                                                            |

## Whose it is (#222)

The ways to pay are the instance's, with the gateway's account behind them. An operator of one organisation of
several, holding the permission there, gets 403 `payment.methods_instance_only`. Test:
`test/endpoint/admin/payment-review.test.ts`.
