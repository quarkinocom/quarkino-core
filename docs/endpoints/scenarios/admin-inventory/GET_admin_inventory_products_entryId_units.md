---
id: GET /admin/inventory/products/{entryId}/units
auth: admin
feature: "—"
permission: inventory.view
test: test/endpoint/admin/product-units.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Reading a product's units mints its implicit one where nothing has yet: the id the thresholds route needs exists from the first read."
---

# GET /admin/inventory/products/{entryId}/units — scenarios

- **Auth:** admin · **Permission:** `inventory.view` (reachable from `settings:manage` and from the tiers that read `inventory` (`orders:manage`, `order_desk:author`, see `legacy-aliases.ts`), #1033)
- **Test:** `test/endpoint/admin/product-units.test.ts`

## A read that may write one row

A product's unit is created on first use (`ensureImplicitUnit`), and until #1280 the first use was a
sale: a product nobody had put in a cart had no unit, so there was no id to set a threshold on. This
read is now a use. It mints the implicit unit once (S9 reads twice and counts one row), and only for
an entry of a product type: an entry that is not a product is a 404 and gets no unit (S10).

The path takes an **entry** id, since that is what the product editor holds, and answers for the
entry's translation group, since that is what stock belongs to. Asking through any sister returns the
same units.

## Refused before anything is minted

An operator of another organisation is answered 404, the same as for an entry that does not exist,
and the refusal comes before the mint, so no unit appears in either organisation's name (S8).

| #   | Given / When                                                                   | Then                                                                                                     | Class     |
| --- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | --------- |
| S1  | a product with its unit                                                        | 200; `units` holds it with `code`, `isImplicit`, `position`, `availability`, `quantity`, both thresholds | happy     |
| S2  | an entry id that does not exist                                                | 404 `NOT_FOUND`                                                                                          | notfound  |
| S3  | a guest; an admin with neither `settings:manage` nor `inventory_config:manage` | 401; 403                                                                                                 | unauth    |
| S8  | 🔒 an operator of another organisation                                         | 404, and no unit is minted                                                                               | ownership |
| S9  | a product no cart has touched                                                  | 200 with its implicit unit, minted once; a second read returns the same id                               | happy     |
| S10 | an entry of a type that is not a product                                       | 404, and no unit is made                                                                                 | notfound  |
| S11 | a unit that was retired (M79 T79.2)                                            | 200; it is listed with `retiredAt`, is not among the live units and cannot be reserved                   | happy     |
| S12 | a product whose reference another unit holds                                   | 200; its unit is minted with `code: null`, and it can be reserved                                        | happy     |

S8 to S10 sit in the file's two closing blocks, which cover this route and the thresholds route
together.

## Retired units are listed

A unit is retired, never deleted (M79 D79.5): the orders, reservations and stock movements that name
it keep their row. This read is the operator's, so it returns the retired ones too, each with the
time in `retiredAt` (`null` on a unit that can be sold). Nothing a customer reads returns one, and a
retired unit is refused a hold whatever stock it still shows (S11).

## A code that is taken

A code names one live unit of an organisation, enforced by the database. A product's own unit copies
the product's `reference` when it is minted, and the copy is not kept afterwards, so the unit of a
product that has since changed its reference may still hold the code a newer product now carries.
The newer product's unit is minted without a code rather than refused (S12): the reference stays on
the product, and the product is sold.

**Not applicable:** `validation` (the path takes any string, and an unknown one is S2), `conflict`,
`feature-gate`, `locale` (codes and counts, no prose), `list` (a product's units are returned whole:
bounded by what one product has, never paginated), `round-trip` (a read), `pii`.
