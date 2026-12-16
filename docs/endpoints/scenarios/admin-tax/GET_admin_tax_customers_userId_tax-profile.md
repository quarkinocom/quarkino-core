---
id: GET /admin/tax/customers/{userId}/tax-profile
auth: admin
feature: "—"
test: test/endpoint/admin/customer-tax.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Returns the VAT id UNMASKED to every caller who passes the guard. `describeCustomerTaxProfile`'s masking branch has no caller anywhere in src/."
perf:
  notBenchable: "single indexed read by user id"
---

# GET /admin/tax/customers/{userId}/tax-profile — scenarios

- **Auth:** admin · **Permission:** `users.view`
- **Test:** `test/endpoint/admin/customer-tax.test.ts`

## 🔴 The masked read does not exist

`describeCustomerTaxProfile(profile, { reveal })` renders the VAT id in full when `reveal` is true
and masked otherwise, and the service says who the true branch is for:

> `reveal` is granted to the owner and to `orders:manage`.

There are five call sites in `src/`. All five pass `reveal: true` — the two `/me/` routes, this
read, the admin write, and the confirmation. **No caller anywhere passes `false`,** so the masked
projection is unreachable code and `maskVatId` reaches only the audit metadata.

That is not a leak to the public: the route is behind an admin guard. It is a control that is
documented, implemented, and never applied — so an operator cannot be given a masked view of a
customer's tax details, and a reviewer reading the service would believe they could. Reported;
scenario 3 pins the behaviour that exists rather than the one described.

## 🔴 And the guard is not the one either docblock names

The routes file says the surface is "behind `orders:manage` — a VAT id and an exemption certificate
are personal data, and the people who need them are the ones who work the orders". The controller
repeats it. The guards are `users.view`, `users.edit` and `users.create`, which expand from
`users:manage` (`legacy-aliases.ts`: `{ resources: ["users", "roles"], actions: MANAGE }`).
`orders:manage` grants `{ resources: ["orders"], readOnlyResources: ["order_workflow", "inventory"] }`
and does not reach `users` at all.

So the order desk the comment describes is **refused**, and a user administrator with no tax or
order grant reads every customer's VAT id in full. Both directions are wrong relative to the stated
design, and unlike the route-vs-capability coarseness catalogued in #956 this one **is** visible to
an actor-driven test, because `users:manage` and `orders:manage` are genuinely separable.

The existing test named "is closed to an admin without `orders:manage`" uses an EDITOR — who lacks
`users:manage` as well — so it passes without establishing the boundary its name claims.

## Scenarios

| #   | Class  | Scenario                              | Expect                                                     |
| --- | ------ | ------------------------------------- | ---------------------------------------------------------- |
| 1   | 200    | a customer with a profile             | the stored profile, `vatIdConfirmed` reflecting the source |
| 2   | 200    | a customer with no profile            | an empty profile, not a 404                                |
| 3   | 200 🔴 | the VAT id in the body                | returned **in full** — the masked branch is unreachable    |
| 4   | 403 🔴 | an admin holding `orders:manage` only | **403** — the capability both docblocks name               |
| 5   | 200 🔴 | an admin holding `users:manage` only  | 200 with the unmasked id — no tax or order grant needed    |
| 6   | 404    | a user id that does not exist         | 404                                                        |
| 7   | 404    | a soft-deleted user                   | 404, not the erased row                                    |
| 8   | 401    | no cookie                             | 401                                                        |
| 9   | 200    | no internal annotations in the body   | the shared `expectNoInternalAnnotations` check             |
