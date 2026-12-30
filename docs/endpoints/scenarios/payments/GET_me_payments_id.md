---
id: GET /me/payments/{id}
auth: user
feature: payments
test: test/endpoint/payments/pay.test.ts
dependsOn:
  - POST /me/payments/
settings: []
i18n: n/a
notes: "An open offline payment is read WITH how to pay it, so a client that lost the start's response can still show the bank details; a settled one is read without."
---

# GET /me/payments/{id} — scenarios

- **Auth:** user · **Feature:** `payments`
- **Test:** `test/endpoint/payments/pay.test.ts`

| #   | Given / When                                                                          | Then                                                                                                                                         | Class                |
| --- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| S1  | an open offline payment; the same once settled                                        | 200 with `next` (how to pay); 200 without                                                                                                    | happy                |
| S2  | 🔴 AC9: another person's payment; an unknown id                                       | the same 404 `payments.payment_not_found`                                                                                                    | ownership + notfound |
| S4  | 🔒 one attempt of each kind that ended without paying, one open, one paid; in Persian | `failure` with `reasonKey`, `reason` in Persian and the operator's words; null for open and paid; the system's own note is not in the answer | happy + locale       |
| S3  | the `payments` feature off                                                            | 404                                                                                                                                          | feature-gate         |

**Not applicable:** `forbidden` (S2), `list`, `round-trip` (a read). `unauth` is held on
the list and on every write of this group, which share the one hook.
