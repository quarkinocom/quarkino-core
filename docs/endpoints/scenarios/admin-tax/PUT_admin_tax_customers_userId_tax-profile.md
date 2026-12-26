---
id: PUT /admin/tax/customers/{userId}/tax-profile
auth: admin
feature: "—"
test: test/endpoint/admin/customer-tax.test.ts
dependsOn:
  - GET /admin/tax/customers/{userId}/tax-profile
settings: []
i18n: error messages only
notes: "Writes the exemption certificate as well as the business details — the keys the customer's own /me route deliberately does not accept. Audited under `customer_tax_profile.write` with the id masked. The exemption guard reads the profile the request LEAVES BEHIND (#831, W7.26), so a null that clears the certificate is refused rather than obeyed."
perf:
  notBenchable: "single upsert by user id"
---

# PUT /admin/tax/customers/{userId}/tax-profile — scenarios

- **Auth:** admin · **Permission:** `users.edit`
- **Depends on:** `GET /admin/tax/customers/{userId}/tax-profile`
- **Test:** `test/endpoint/admin/customer-tax.test.ts`

## The admin route writes what the customer route refuses

`putMyTaxProfile` and this handler call the same service, and the difference is the schema:

> A customer may declare a business and a VAT id; an exemption certificate is an admin's decision,
> so those keys are not in this route's schema.

That is a boundary a test should hold from both sides, because it lives in two schemas rather than
in one guard. It is asserted from the customer's side in the account bundle; here the admin side is
asserted to accept them.

## An expiry that stops exempting on its own

`exemptionValidUntil` is checked against an injected `at`, never `new Date()`, and
`certificateActive` treats `null` as open-ended. So a lapsed certificate stops exempting without
anything having to un-tick `taxExempt`, and the flag stays true on the row — which means **reading
the flag is not the same as reading the treatment**. A test that asserts `taxExempt: true` and
stops has asserted the thing that does not decide the tax.

## Scenarios

| #   | Class       | Scenario                                                                                               | Expect                                                                          |
| --- | ----------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| 1   | 200         | write business details and a VAT id                                                                    | 200, and the row reads back with them                                           |
| 2   | 200         | write an exemption with a reference and an expiry                                                      | 200, round-tripped through the read endpoint                                    |
| 3   | 422         | `taxExempt: true` with no `exemptionReference`                                                         | 422 — an exemption without a certificate is not an exemption                    |
| 3b  | 422 🔴      | `taxExempt: true` with `exemptionReference: null`                                                      | 422 — the stored certificate is what the same request was clearing (#831)       |
| 3c  | 422 🔴      | `exemptionReference: null` alone, on an exempt profile                                                 | 422 — the guard reads the profile the request leaves behind, not its flag       |
| 3d  | 200         | `taxExempt: false` **and** `exemptionReference: null`                                                  | 200 — the same null is honoured once nothing claims the exemption               |
| 4   | 422         | an unparseable `exemptionValidUntil`                                                                   | 422 naming the field                                                            |
| 5   | 200 🔴      | a certificate whose `exemptionValidUntil` is in the past                                               | the row keeps `taxExempt: true` **and** the sale is taxed normally              |
| 6   | 200         | the write is audited                                                                                   | one `customer_tax_profile.write` entry whose metadata carries the **masked** id |
| 7   | 200 🔴      | the audit never carries the full id                                                                    | the unmasked number appears nowhere in the entry                                |
| 8   | 404         | a user id that does not exist                                                                          | 404, and nothing written                                                        |
| 9   | 403 🔴      | an admin holding `orders:manage` only                                                                  | 403                                                                             |
| 10  | 401         | no cookie                                                                                              | 401                                                                             |
| 11  | 400         | an undeclared property in the body                                                                     | 400 `REQUEST_VALIDATION` — the body schema is strict                            |
| 12  | 200, 403 🔴 | `users.edit` alone, the whole form with the exemption unchanged; then with one exemption field changed | 200; 403 `tax.exemption_needs_confirm_capability`                               |

## 🔴 On scenario 5

This is the scenario that separates the stored flag from the applied treatment. Both are true
statements about the same customer and only one of them decides what the buyer pays.

## 🔴 The exemption guard reads what the request leaves behind (#831)

It used to read `input.exemptionReference ?? existing?.exemptionReference`, and `??` falls back on
an explicit `null` as well as on an absent key. So `{ "taxExempt": true, "exemptionReference": null }`
satisfied "an exemption needs a certificate" **using the certificate the same request was about to
clear** — 200, and a tax-exempt customer with nothing behind it. Scenario 3b.

The other side of it was the flag: the guard tested `input.taxExempt === true`, so a request naming
only the reference never reached it, and clearing the certificate on an already-exempt profile was
never judged at all. Scenario 3c.

Both halves now come from the state the request would leave behind, and the guard runs whenever the
request names either of them. A request naming neither is deliberately **not** judged on it —
refusing an unrelated edit because a stored row is already in a state this code can no longer create
would be a second defect wearing the repair as a disguise. Scenario 3d is the pair that makes it a
rule about the result rather than about `null`: the same null is honoured the moment the profile it
leaves behind no longer claims an exemption.

Found by widening `test/endpoint/_meta/patch-null-clears.test.ts` for #831, whose reported subject
was a campaign. The registry had matched `?? existing.<column>` and both services write
`?? existing?.<column>`.

## 🔴 Two refusals that are not the same refusal

The body schema is strict, so an undeclared key or a missing required one is a **400**
`REQUEST_VALIDATION` raised by ajv before the handler runs. An exemption with no certificate
reference, and an expiry that will not parse, are **422** raised by the service and the controller.
Both are "the request was wrong"; only one of them is a statement about tax. A test that accepted
either status for both would not notice the day a service rule became a schema rule and stopped
carrying its own message key.
