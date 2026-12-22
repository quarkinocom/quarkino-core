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

| #   | Given / When                               | Then                                                                                    | Class      |
| --- | ------------------------------------------ | --------------------------------------------------------------------------------------- | ---------- |
| S1  | no `productUnitIds`                        | 201; one line per unit whose quantity is tracked, `OPEN`, opened by the caller; audited | happy 201  |
| S2  | one unit named                             | 201 with one line                                                                       | happy 201  |
| S3  | only a unit nobody tracks                  | 422 naming `productUnitIds`; nothing is written                                         | validation |
| S4  | 501 units; an empty list; an unknown field | 400                                                                                     | validation |
| S5  | a guest; an admin without the permission   | 401; 403                                                                                | 🔒 authz   |
| S6  | 🔒 a unit of another organisation          | 422, as a unit there is none of                                                         | ownership  |

**Not applicable:** `notfound`, `locale`.

## One open count per unit (#8: F-094)

A unit already on an open count is refused a second one: 409 `inventory.stocktake_unit_already_counted`, and nothing is written. Two open counts on one unit would each reconcile against the same movements. Tested in `test/integration/stocktake.test.ts`.

**Round 2 of #8.** Ids that cannot be counted (unknown, retired, not tracked by quantity) are refused `422` `inventory.stocktake_units_not_countable`, listed in `details.productUnitIds`, and nothing is opened (F-476).
