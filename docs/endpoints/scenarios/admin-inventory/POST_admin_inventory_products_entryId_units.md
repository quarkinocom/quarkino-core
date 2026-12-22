---
id: POST /admin/inventory/products/{entryId}/units
auth: admin
feature: "—"
permission: inventory.config
test: test/endpoint/admin/product-variants.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "The first variant of a product is the product's own unit, promoted: same id, same stock, same history. The combination and the code are held unique by the database among units that are not retired."
---

# POST /admin/inventory/products/{entryId}/units — scenarios

- **Auth:** admin · **Permission:** `inventory.config` (reachable from `settings:manage` and from `inventory_config:manage`, #1033)
- **Test:** `test/endpoint/admin/product-variants.test.ts`

## The first variant is the product's own unit

A product has one unit from its first use, and that unit carries its history: stock movements, holds,
order lines, a waitlist. The first variant created is that unit, given its option values (M79 D79.2),
so every row that pointed at it still does (S1). A product nothing has used yet is given the unit and
promoted in one transaction (S2). A later variant is a new unit and starts with no stock: stock is
recorded for it, not assumed.

Once a product has a variant it has no unit of its own, and is not given another: the units list
does not mint one, and a product-level sale answers 409 `inventory.variant_required` (S2).

## The options a product varies by

The product type offers options (a `select` field with `variantOption: true`). A product's first
variant decides which of them the product uses, and every later variant names exactly that set (S3):
a hat on a clothing type varies by colour and not by size. A product varies by at most three options,
and has at most one hundred variants on sale at once (S5); retired variants do not count.

## Refused by the database

That a product holds each combination once and an organisation each code once is decided by two
partial unique indexes (T79.2). The route writes and reports which rule refused, as a 409 (S6); it
asks neither question first, because two concurrent creates would both be told yes.

| #   | Given / When                                                                     | Then                                                                                                | Class      |
| --- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a product with its unit, a hold and a stock movement; its first variant          | 201; the unit's id is unchanged, `isImplicit` false; the hold and the ledger still name it; audited | happy      |
| S2  | a product nothing has used; a first, then a second variant                       | 201 each; the first is the promoted unit, the second a new one with no stock; no own unit is minted | round-trip |
| S3  | a product whose first variant used `size`; a variant naming `colour` too or only | 422 naming `colour`: the product's options are fixed                                                | validation |
| S4  | a value outside the list; an undeclared key; no option; a missing one            | 422 naming each field, with the field engine's messages                                             | validation |
| S5  | a fourth option; the 101st variant on sale; then one more after a retirement     | 422 naming `optionValues` twice; then 201                                                           | validation |
| S6  | a combination the product has; a code another unit carries                       | 409 each, saying which; nothing of the refused product is promoted                                  | conflict   |
| S7  | no `optionValues`, an unknown property, a non-string value; an unknown entry     | 400 each; 404                                                                                       | notfound   |
| S8  | a guest; an admin with neither `settings:manage` nor `inventory_config:manage`                                      | 401; 403                                                                                            | unauth     |
| S9  | 🔒 an operator of another organisation                                           | 404, and nothing is written                                                                         | ownership  |

S9 sits in the file's closing block, which covers the three variant routes together.

**Not applicable:** `feature-gate`, `locale` (codes and option keys; the messages are the error
contract's), `list`, `pii`.

**Round 2 of #8.** Of two first variants at once the loser is checked against the winner's option set after losing the promotion, `422` when it names other axes (F-479).
