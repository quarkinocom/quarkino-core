---
id: GET /admin/gift-packaging/
auth: admin
feature: cart
test: test/endpoint/admin/gift-packaging.test.ts
dependsOn: [POST /admin/gift-packaging/]
settings: []
i18n: error messages only
notes: "The shop's wrappings, by position then name, each with `missingCurrencies`: the active currencies it has no price in. Scoped to the operator's organisation; never a list of people."
---

# GET /admin/gift-packaging/ — the wrappings the shop offers, and where it offers none

- **Tier:** 4 · **Auth:** admin (`shipping.list` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/gift-packaging.test.ts`

## A price per currency, and the gaps said

An option is offered in a basket only when it has a price in the basket's currency. The list says
where it has none, in `missingCurrencies`, counted against the **active** currencies: a currency the
instance knows but has switched off is no basket's currency, and is left out.

| #   | Given / When                                   | Then                                                                      | Class              |
| --- | ---------------------------------------------- | ------------------------------------------------------------------------- | ------------------ |
| S1  | one option priced in EUR, with EUR and USD on  | 200; the option, `missingCurrencies: ["USD"]` (GBP, switched off, absent) | happy + list       |
| S5  | no session; an operator without the capability | 401; 403                                                                  | unauth + forbidden |

**Not applicable:** `validation` (no input), `notfound`, `conflict`, `ownership` (the operator's
organisation scopes it), `locale` (names are the operator's, as typed), `pii`, `ratelimit`,
`round-trip`, `feature-gate`.
