---
id: POST /admin/inventory/units/{id}/retire
auth: admin
feature: "—"
permission: inventory.config
test: test/endpoint/admin/product-variants.test.ts
dependsOn:
  - POST /admin/inventory/products/{entryId}/units
settings: []
i18n: error messages only
notes: "A variant is retired, never deleted. There is no route back: the combination and the code are free, and the operator creates the variant again."
---

# POST /admin/inventory/units/{id}/retire — scenarios

- **Auth:** admin · **Permission:** `inventory.config` (reachable from `settings:manage` and from `inventory_config:manage`, #1033)
- **Test:** `test/endpoint/admin/product-variants.test.ts`

## Retired, not deleted

The orders, holds and stock movements that name a variant keep their row, so the variant keeps its
own (M79 D79.5). Retired, it is offered to nobody: it is not among the product's units on sale, it is
refused a hold, and it has no say in the product's sale window. The operator's list still returns it,
with the time in `retiredAt`. Its combination and its code are free for a new variant (S1).

The product reads as available from the variants that remain, and as sold with none left. A product
whose variants are all retired is not handed a unit of its own again: the operator starts again by
creating a variant (S2).

A product's own unit is not retired. Taking a product off sale is the product's status, and retiring
its only unit would leave something published that nobody can buy without saying so.

| #   | Given / When                                                                                            | Then                                                                                                                 | Class     |
| --- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | a product with two variants; the one in stock is retired, with a reason                                 | 200 with `retiredAt`; gone from the units on sale, marked in the list; audited; the product reads `sold`; free again | happy     |
| S2  | retired twice; edited after; a product's own unit                                                       | 409 each; a product with every variant retired is given no unit of its own                                           | conflict  |
| S3  | no reason; no such unit; a guest; an admin with neither `settings:manage` nor `inventory_config:manage` | 400; 404; 401; 403                                                                                                   | unauth    |
| S9  | 🔒 an operator of another organisation                                                                  | 404, and nothing is written                                                                                          | ownership |

S9 sits in the file's closing block, which covers the three variant routes together.

**Not applicable:** `validation` beyond S3 (the body is a reason), `round-trip` (S1 reads it back
through the list), `feature-gate`, `locale`, `list`, `pii`.
