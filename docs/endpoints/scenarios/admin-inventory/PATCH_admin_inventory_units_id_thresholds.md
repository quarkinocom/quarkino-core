---
id: PATCH /admin/inventory/units/{id}/thresholds
auth: admin
feature: "—"
permission: inventory.config
test: test/endpoint/admin/product-units.test.ts
dependsOn:
  - GET /admin/inventory/products/{entryId}/units
settings:
  - commerce_stock_low_alert
i18n: n/a
notes: "Two different decisions on one row: at what balance to warn, and at what balance to stop selling. The stop may not be above the warning."
---

# PATCH /admin/inventory/units/{id}/thresholds — scenarios

- **Auth:** admin · **Permission:** `inventory.config` (reachable from `settings:manage` and from `inventory_config:manage`, #1033)
- **Test:** `test/endpoint/admin/product-units.test.ts`

## What the two numbers do

`lowStockThreshold` is when the shop is told: with the low-stock alert on, a unit at or below it is
counted by the operations alert (S1 runs the alert and reads one). `stopSellThreshold` is when the
shop stops: a hold on a unit at or below it is refused (S2 sets it to the one piece there is, and the
reserve returns nothing). They are separate because a shop may want telling at five and want selling
to go on to zero. Both were columns the alert and the reserve already read; until #1280 nothing could
set them.

## The rule is checked against the row, not the body

A stop above the warning would stop the sale before anyone was warned. The check runs on what the
unit will hold after the write, so a body that names only the stop is measured against the stored
warning (S4: the warning is 2, a stop of 3 is a 422 on `stopSellThreshold`, and the row is
unchanged). Either may be sent alone, and `null` clears one (S3).

## Audited with both sides

The write records `product_unit.thresholds` with the values before and after (S1), since a threshold
that stops sales is a decision somebody will be asked about.

| #   | Given / When                                                                   | Then                                                                                             | Class              |
| --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | both thresholds                                                                | 200 with the unit; stored; an audit row with `before` and `after`; the low-stock alert counts it | round-trip         |
| S2  | a stop-sell threshold at the unit's balance                                    | 200; a hold on the product is then refused                                                       | happy              |
| S3  | one threshold alone, then `null` for it                                        | 200; the other is kept, the named one cleared                                                    | happy              |
| S4  | a stop above the stored warning                                                | 422 on `stopSellThreshold`; nothing stored                                                       | validation         |
| S5  | a negative number, a fraction, an empty body, an unknown field                 | 400 each                                                                                         | validation         |
| S6  | a unit id that does not exist                                                  | 404 `NOT_FOUND`                                                                                  | notfound           |
| S7  | a guest; an admin with neither `settings:manage` nor `inventory_config:manage` | 401; 403                                                                                         | unauth             |
| S8  | 🔒 an operator of another organisation                                         | 404; the unit is unchanged                                                                       | ownership          |
| S9  | 🔴 `maxPerOrder: 5`, then `null`; then 0 and 1000                              | 200 with `unit.maxPerOrder` 5, then null; 400 both (`order-cap.test.ts` S2, S5)                  | happy + validation |

**Not applicable:** `conflict` (the last write wins: two operators setting one unit's thresholds is
not a race the shop loses anything to), `feature-gate`, `locale`, `list`, `pii`.
