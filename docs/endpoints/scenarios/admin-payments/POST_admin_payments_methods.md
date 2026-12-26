---
id: POST /admin/payments/methods
auth: admin
feature: "—"
test: test/endpoint/admin/payments.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Credentials are write-only: stored secret-boxed, returned as field NAMES in `credentialFields`. The guard that keeps them out of a response is the RESPONSE SCHEMA, not the mapper. ✅ #906: the plaintext `settings` beside them may not name a credential."
perf:
  notBenchable: "single insert plus a secret-box write"
---

# POST /admin/payments/methods — scenarios

- **Auth:** admin · **Permission:** `payment_methods.create`
- **Test:** `test/endpoint/admin/payments.test.ts`

## 🔴 AC1, and the assertion that cannot fail

> Provider credentials are write-only: stored encrypted, returned masked to field names, and absent
> from list, detail and error responses alike.

The existing coverage next door asserts the create response with:

```ts
expect(JSON.stringify(method)).not.toContain("sk_live_hidden");
```

**That cannot fail.** Credentials are secret-boxed, so no response can contain the submitted value
whatever the masking does. It passes because of the encryption and would keep passing if the masking
were deleted entirely. Same shape as the two inert assertions found on the shipping-carrier surface
in T30.42, and the fix is the same: **match the shape, not the literal.**

This file walks the body for the stored blob's shape (`/^v\d+:/`) and for the `credentials` key by
name, reporting the path when it finds one. And it pins the premise the walk rests on — that the
stored value really is boxed — because if credentials were ever stored in plaintext the blob would
not match and the walk would pass over it.

It also covers the rest of AC1's sentence, which nothing reached: **list, detail, and the error
path**. The error path is the one a masking bug most often survives, because a validation failure
that echoes the offending body back is a different code path from the success mapper.

## 🔴 The mapper is not the guard — the response schema is

Making the mapper return `credentials` changes **nothing**: the route's response schema does not
declare the property, and Fastify strips what it does not declare. The scenarios stay green.

Only breaking **both** — the mapper returning the blob and `paymentMethodSchema` declaring
`credentials` — reddens them.

This is the second surface in this programme where the mapper looked like the guard and the schema
was; the first was a PII check on an admin user mapper. It is worth stating as a property of the
codebase rather than an incident: **an undeclared property cannot leak, so a masking bug is only
reachable through a schema change, and a sabotage aimed at the mapper alone will report a guard that
is not there as working.**

## ✅ The bag beside the credential (#906)

A payment method holds the same pair of columns a shipping carrier does: `credentials`, encrypted and
masked, and `settings`, stored and returned in the clear. #906 reports the carrier. This surface was
found by the schema derivation in `test/endpoint/_meta/plaintext-config-blobs.test.ts` — every model
declaring both halves — which is why the guard is one shared module and not a check written here.

A `settings` key whose NAME reads as a credential (`key`, `secret`, `token`, `password`, any case, at
any depth) is refused **422**, every offender named at once, and nothing is written. `sandbox` and
`callback_url` — what the Zarinpal provider actually reads out of the blob — are unaffected.

## Scenarios

| #   | Class  | Scenario                                                  | Expect                                                                          |
| --- | ------ | --------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1   | 201 🔴 | **AC1** — create, then list, detail and an error response | `credentialFields` by name; no blob and no `credentials` key on any of the four |
| 2   | 🔴     | the stored value is boxed                                 | the premise the walk rests on                                                   |
| 3   | 422    | an unknown provider                                       | 422                                                                             |
| 3b  | 422 ✅ | `settings: { apiKey, sandbox }`                           | 422 naming `settings.apiKey`; no row written — **#906**                         |
| 3c  | 201 ✅ | `settings: { sandbox, callback_url }`                     | 201, and the blob is stored verbatim — the half that must keep working          |
| 4   | 409    | a duplicate key                                           | 409                                                                             |
| 5   | 401    | no cookie                                                 | 401                                                                             |

## Whose it is (#222)

The ways to pay are the instance's, with the gateway's account behind them. An operator of one organisation of
several, holding the permission there, gets 403 `payment.methods_instance_only`. Test:
`test/endpoint/admin/payment-review.test.ts`.
