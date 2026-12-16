---
id: POST /admin/tax/customers/{userId}/vat-id/confirm
auth: admin
feature: "—"
test: test/endpoint/admin/customer-tax.test.ts
dependsOn:
  - PUT /admin/tax/customers/{userId}/tax-profile
settings: []
i18n: error messages only
notes: "The single action that turns an id no registry could confirm into one that zero-rates a cross-border B2B sale. Guarded by `users.create`."
perf:
  notBenchable: "single update by user id"
---

# POST /admin/tax/customers/{userId}/vat-id/confirm — scenarios

- **Auth:** admin · **Permission:** `users.create`
- **Depends on:** `PUT /admin/tax/customers/{userId}/tax-profile`
- **Test:** `test/endpoint/admin/customer-tax.test.ts`

## What this endpoint decides

`isConfirmedVatId` is `valid && !unverified && source !== "format"`, and `reverseChargeDenial`
returns `"vat_id_unverified"` for anything else. With no registry provider configured — the default
for this instance and for the suite — **every** VAT id is `source: "format"`, so this endpoint is
the only route by which any sale becomes a reverse charge at all.

That makes it a money endpoint wearing a data-entry endpoint's clothes. Scenario 1 proves it the
way the bundle's first acceptance criterion asks: one buyer, one basket, a real checkout on either
side of the confirmation.

## 🔴 The guard is `users.create`

Confirming a VAT id zero-rates a sale, and the permission that opens it is "create users". An
operator granted `users:manage` to administer accounts — and nothing tax- or order-shaped — can
make cross-border sales tax-free, and the seller carries the tax if the id turns out not to exist.

Meanwhile the capability both docblocks name for this surface, `orders:manage`, does not reach it:
`{ resources: ["orders"], readOnlyResources: ["order_workflow", "inventory"] }` never touches
`users`. The order desk the comment describes is refused; the user administrator it does not
mention decides the tax.

This is the third arrival at the same question this round, after `notifications:manage` granting
`process` (#925) and wallet adjustment gated on `users.*` (#942). It differs from the coarseness
catalogued in #956 in one respect that matters for testing: `users:manage` and `orders:manage` are
**separable**, so unlike a `users.create`-versus-`users.edit` swap this one an actor can see.
Scenarios 5 and 6 are the pair that sees it.

## Scenarios

| #   | Class  | Scenario                                             | Expect                                                                                                                             |
| --- | ------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 200 🔴 | **AC1** — checkout before and after the confirmation | before: tax charged, `reverseChargeDenied: "vat_id_unverified"`; after: 0% and `kind: "reverse_charge"`                            |
| 2   | 200    | the profile reads back                               | `vatIdValidationSource: "manual"`, `vatIdConfirmed: true`                                                                          |
| 3   | 200    | `valid: false`                                       | records the refusal; the sale is still taxed                                                                                       |
| 4   | 200 🔴 | audited under its own action with the id masked      | one `vat_id.confirm` entry; the unmasked number appears nowhere in it                                                              |
| 5   | 403 🔴 | an admin holding `orders:manage` only                | **403** — the capability the docblocks name                                                                                        |
| 6   | 200 🔴 | an admin holding `users:manage` only                 | **200** — administering accounts confers the power to zero-rate a sale                                                             |
| 7   | 404    | a user id that does not exist                        | 404                                                                                                                                |
| 8   | 400    | `valid` absent                                       | 400 `REQUEST_VALIDATION`                                                                                                           |
| 9   | 422 🔴 | a confirmation on a customer with no VAT id          | **422** — predicted a 200 no-op; the service is stricter, and answering 200 would let a panel show "confirmed" over an empty field |
| 10  | 401    | no cookie                                            | 401                                                                                                                                |

## 🔴 On scenario 1

The acceptance criterion says _checkout_, not _price_. `test/integration/tax-place-of-supply.test.ts`
already asserts the confirmation through `priceOne`, which is the pricing preview. A preview and an
order can disagree — that is what the whole frozen-snapshot design exists to survive — so the
scenario places a real order on each side and reads the tax off the persisted row.
