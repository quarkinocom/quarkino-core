---
id: GET /admin/inventory/units
auth: admin
feature: "—"
permission: inventory.view
test: test/endpoint/admin/stocktakes.test.ts
dependsOn:
  - GET /admin/inventory/products/{entryId}/units
settings: []
i18n: n/a
notes: "One row per unit across every product, the emptiest first. A product nobody carted or opened has no unit yet, and no row."
---

# GET /admin/inventory/units — scenarios

- **Auth:** admin · **Permission:** `inventory.view`
- **Test:** `test/endpoint/admin/stocktakes.test.ts`

Stock across every product (D5 of #1470): what to order, and what is gone, without opening the products one
by one. A row is a unit as the product's own list shows it, with the product it is of. The product is
named by its sister in the default language.

`stock=low` is the low-stock alert's own rule, at or under the threshold, so the list and the alert agree.
`stock=out` is a unit whose quantity is tracked and is nought: a unit that is sold by its availability
alone has no quantity to run out of.

| #   | Given / When                                                                        | Then                                                                                                                             | Class      |
| --- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | three units, one low, one empty, one full                                           | 200; emptiest first, each with its product's title and entry id                                                                  | happy 200  |
| S2  | `stock=low`; `stock=out`                                                            | the low one and the empty one with a threshold; the empty one that is tracked                                                    | list       |
| S3  | `q` with part of a code; of a title; of neither                                     | that unit; that product's units; none, with `total: 0`                                                                           | list       |
| S4  | a retired unit; with `includeRetired=true`                                          | left out; listed                                                                                                                 | list       |
| S5  | `pageSize=1`, then page 2                                                           | one row each, `total` the whole                                                                                                  | list       |
| S6  | `stock=none`; an unknown parameter                                                  | 400; 400                                                                                                                         | validation |
| S7  | a guest; an admin without the permission                                            | 401; 403                                                                                                                         | 🔒 authz   |
| S8  | 🔒 an operator of another organisation                                              | 200 with none of these units                                                                                                     | ownership  |
| S9  | `locationId` of a location holding 3 of a unit's 5, and of one emptied since (#358) | 200; that unit alone, `quantity` 5 and `quantityAtLocation` 3; null without the filter; another organisation's location: no rows | happy 200  |

**Not applicable:** `conflict`, `round-trip` (a read), `locale` (codes and counts), `pii`.
