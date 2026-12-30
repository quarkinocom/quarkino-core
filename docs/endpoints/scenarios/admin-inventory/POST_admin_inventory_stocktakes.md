---
id: POST /admin/inventory/stocktakes
auth: admin
feature: "—"
permission: stocktake.create
test: test/endpoint/admin/stocktakes.test.ts
dependsOn:
  - GET /admin/inventory/units
settings: []
i18n: n/a
notes: "Snapshots what the system believes. Stock is not frozen."
---

# POST /admin/inventory/stocktakes — scenarios

- **Auth:** admin · **Permission:** `stocktake.create`
- **Test:** `test/endpoint/admin/stocktakes.test.ts`

Opens a count (M67 T67.4) and writes down what the system believes is on the shelf, line by line. Stock goes on moving while it is counted: the close takes what moved into account.

| #   | Given / When                                                          | Then                                                                                                                                          | Class      |
| --- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | no `productUnitIds`                                                   | 201; one line per unit whose quantity is tracked, `OPEN`, opened by the caller; audited                                                       | happy 201  |
| S2  | one unit named                                                        | 201 with one line                                                                                                                             | happy 201  |
| S3  | only a unit nobody tracks                                             | 422 naming `productUnitIds`; nothing is written                                                                                               | validation |
| S4  | 501 units; an empty list; an unknown field                            | 400                                                                                                                                           | validation |
| S5  | a guest; an admin without the permission                              | 401; 403                                                                                                                                      | 🔒 authz   |
| S6  | 🔒 a unit of another organisation                                     | 422, as a unit there is none of                                                                                                               | ownership  |
| S7  | `stockLocationId` of a location holding part of a unit's stock (#358) | 201 with `location`; one line per unit it holds, its figure there; a sale elsewhere moves nothing, and the close corrects that location alone | happy 201  |
| S8  | a unit named that the location is not known to hold                   | 201; expected 0                                                                                                                               | happy 201  |
| S9  | 🔒 another organisation's location; a retired one                     | 404 `inventory.location_not_found`; 409 `inventory.location_retired`                                                                          | ownership  |

**Not applicable:** `locale`.

## One open count per unit (#8: F-094)

A unit already on an open count of the same location (or on one opened before counts had a location, which is of every place) is refused a second one: 409 `inventory.stocktake_unit_already_counted`, and nothing is written. `details.stocktake` is the open one: `{id, note, openedBy {id, name}, location}`, for a link and a name; the sentence carries no id. Two open counts on one unit would each reconcile against the same movements. Tested in `test/integration/stocktake.test.ts`.

**Round 2 of #8.** Ids that cannot be counted (unknown, retired, not tracked by quantity) are refused `422` `inventory.stocktake_units_not_countable`, listed in `details.productUnitIds`, and nothing is opened (F-476).
