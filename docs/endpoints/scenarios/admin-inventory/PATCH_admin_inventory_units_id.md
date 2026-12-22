---
id: PATCH /admin/inventory/units/{id}
auth: admin
feature: "—"
permission: inventory.config
test: test/endpoint/admin/product-variants.test.ts
dependsOn:
  - POST /admin/inventory/products/{entryId}/units
settings: []
i18n: error messages only
notes: "Option values change only while no cart or order line names the variant: a line says which size was bought. Stock is not written here; thresholds have their own route."
---

# PATCH /admin/inventory/units/{id} — scenarios

- **Auth:** admin · **Permission:** `inventory.config` (reachable from `settings:manage` and from `inventory_config:manage`, #1033)
- **Test:** `test/endpoint/admin/product-variants.test.ts`

## What may change, and until when

A unit's code, position, dimensions, sale window and whether its quantity is counted are an operator's
to set at any time, on a variant and on a product's own unit alike (S1, S3). An empty code clears it.

`optionValues` says which combination a variant is, and an order line that names the variant says
which size somebody bought. So the combination changes only while no cart or order line references
the unit (S2): after that the operator retires it and creates another. A product's own unit has no
combination to change (S3): its first variant is made with the create route.

The new combination is held to the product's option set, read from its other variants on sale, and to
the two identity rules of the database (S3). A retired unit is not edited at all.

| #   | Given / When                                                                                               | Then                                                                               | Class      |
| --- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------- |
| S1  | code, position, `tracksQuantity`, a weight and a sale window; then an empty code                           | 200; stored and returned; audited with both sides of what changed; code cleared    | round-trip |
| S2  | new option values; then again once a cart line names the variant                                           | 200, signature rewritten; then 409, while its code and position still change       | conflict   |
| S3  | another variant's combination, or its code; a wider option set; a product's own unit                       | 409, 409; 422 naming the option; 422 naming `optionValues`, other fields still 200 | validation |
| S4  | a sale window that ends before it starts; a day that is not one; an empty or unknown body                  | 422 naming `saleTo`, `saleFrom`; 400                                               | validation |
| S5  | a unit that does not exist; a guest; an admin with neither `settings:manage` nor `inventory_config:manage` | 404; 401; 403                                                                      | unauth     |
| S9  | 🔒 an operator of another organisation                                                                     | 404, and nothing is written                                                        | ownership  |

A retired unit answers 409 (the retire route's S2). S9 sits in the file's closing block, which covers
the three variant routes together.

**Not applicable:** `feature-gate`, `locale`, `list`, `pii`.

**Round 2 of #8.** A combination is edited in one transaction that locks the unit: the carts and orders that name it, and a retire, are seen or wait (F-480); a retired unit is refused `409` `inventory.unit_retired`.
