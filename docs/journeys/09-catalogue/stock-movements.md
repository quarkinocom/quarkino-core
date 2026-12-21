# Stock movements

Every change to how many there are is a line in a ledger that is never edited: so many came in, or went out, at this
moment, for this reason, by this person. The figure on the shelf is the sum of the lines. A stock keeper records the
lines that no sale and no claim writes for them, says how few is too few, and decides what the reasons are called.

## Who, and what must be true first

- **Actors.** An operator with `inventory.view` to look; `inventory.config` to record stock, set thresholds and edit
  reasons. The system: each sale, cancelled sale, claim, stocktake and import writes its own lines.
- **Records.** A unit ([variants and units](variants-and-units.md)); an active reason; a default stock location.
- **Settings.** `commerce_stock_low_alert` (off until set to exactly `true`) sends the low-stock warning;
  `commerce_stock_drift_alert` the warning that a figure and its ledger disagree. Neither is seeded among the
  declared settings [src/services/settings/setting-specs.ts]; an operator of 04-instance creates the row by hand.
- **Switch.** None on these routes.
- **Screen.** `inventory` ([screens](../../admin-panel/screens.md)).

## The map

```mermaid
flowchart TD
  R["Reasons: delivery, damaged, stolen, the shop's own"] --> M["POST /admin/inventory/units/{id}/movements"]
  M -->|"in: balance above nought, unit was sold"| ON["Back on sale"]
  M -->|"out: balance reaches nought"| OFF["Sold out"]
  M -->|"unit is held"| H["Figure changes, the hold stays"]
  M -->|"would fall below nought: 422"| X["Nothing is written"]
  SALE["Sale: one out"] --> LED["The ledger"]
  BACK["Cancelled sale: one in"] --> LED
  ST["Stocktake close"] --> LED
  IMP["Import"] --> LED
  M --> LED
  ON --> W["Waitlist, within a minute"]
  LED --> LOW["Low-stock warning, four times a day at most once per unit"]
```

Six kinds, fixed in the code, and reasons under each. `GET /admin/inventory/kinds` says which way each goes.

| Kind                   | Way    | Who writes it                    | Reasons that come with the system                |
| ---------------------- | ------ | -------------------------------- | ------------------------------------------------ |
| `stock_in`             | in     | operator, import                 | `opening_balance`, `delivery`                    |
| `sold_out`             | out    | a sale only                      | `sale`                                           |
| `returned_in`          | in     | a cancelled sale or a claim only | `sale_cancelled`, `customer_return`              |
| `returned_to_supplier` | out    | operator, import                 | `faulty_to_supplier`                             |
| `written_off`          | out    | operator, import                 | `damaged`, `lost`, `stolen`                      |
| `adjustment`           | either | operator, stocktake              | `reconciliation`, `stocktake`, `cost_correction` |

## Journeys

### J1. See what is low and what is gone

**Where they are.** Monday morning, the Inventory screen.

1. `GET /admin/inventory/units?stock=low` → units at or under their own low-stock threshold, emptiest first, each
   with its product's title. `stock=out` → units that are counted and have none.
2. They search for a code or part of a title in any language → `q=`. They sort by `quantity`, `code` or
   `createdAt`, and turn pages.
3. They open one ([variants and units](variants-and-units.md), J1).

**Result.** A list to order from.

**If, and else.**

| What is different                                       | The answer                             | What the person sees       | What they can do next                               |
| ------------------------------------------------------- | -------------------------------------- | -------------------------- | --------------------------------------------------- |
| nothing low                                             | `200`, `total: 0`                      | "nothing to order"         | but units without a threshold are never low: say so |
| a product nobody has ever opened or bought              | not in the list                        | it has no unit yet         | open its Stock tab once                             |
| the product is in the trash                             | the row, `product: null`               | a code without a name      |                                                     |
| `stock=none`, an unknown parameter                      | `400`                                  |                            |                                                     |
| a word in over a thousand titles                        | only those thousand are looked through | an incomplete list, unsaid | narrow the word                                     |
| retired units                                           | left out, unless `includeRetired=true` |                            |                                                     |
| a coarse grant of another desk, such as `orders:manage` | `200`: it may look                     | no buttons                 |                                                     |

**What else changes.** Nothing. This read is experimental in the contract.

**Order and time.** A photograph; reload before acting on a figure.

**Can it be taken back.** Nothing to take back.

### J2. Record a delivery, a breakage or a correction

**Where they are.** A unit's row. "Record stock" opens a small form.

1. The reason list → `GET /admin/inventory/reasons` (active ones; `?kind=` narrows), with the kinds from
   `GET /admin/inventory/kinds` to group them and to know the sign. The form asks "how many" and puts the minus itself
   where the kind goes out.
2. Twelve arrived → `POST /admin/inventory/units/{id}/movements`
   `{quantity: 12, reasonKey: "delivery", note: "box 3 was open"}` → `201` and the unit with its new quantity.
3. The row shows it, and "on sale" if it was sold out.
4. "Why is this three?" → `GET /admin/inventory/units/{id}/movements`: every line of that unit, newest first, with its
   reason, who wrote it (`null` for the system), what caused it, and `balance`, what all of them add up to. `reasonKey`
   and a range of dates narrow it. What the shop paid is not there.

**Result.** One line more, with who, when, how many and why. A unit that was `sold` and now has some is `in_stock`; one
that was `in_stock` and now has none is `sold`; a `reserved` one stays. The product is the best of its units.

**If, and else.**

| What is different                                                   | The answer                                                      | What the person sees                                                      | What they can do next                                                           |
| ------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| nought, a fraction, beyond a million either way, a note over 500    | `400`                                                           | the field                                                                 |                                                                                 |
| a delivery with a minus, a breakage without                         | `422` `quantity`, `inventory.movement_sign_mismatch`            | "this goes the other way"                                                 |                                                                                 |
| more out than there is                                              | `422` `quantity`, `inventory.stock_below_zero`; nothing written | "there are only 3"                                                        | count, then use an adjustment                                                   |
| an unknown reason, or one switched off since the form opened        | `422` `reasonKey`, `inventory.reason_not_declared`              |                                                                           | load the reasons again                                                          |
| `sale`, `customer_return` and the like                              | `422` `reasonKey`, `inventory.reason_not_an_operators`          | should not be in the picker: leave out kinds `sold_out` and `returned_in` | use an adjustment                                                               |
| `stocktake`, `opening_balance`, `reconciliation`, `cost_correction` | **accepted**                                                    | a line that looks like the system's                                       | the picker should hide them                                                     |
| no default stock location                                           | `409` `inventory.no_default_location`                           |                                                                           | **dead end** here                                                               |
| unknown unit, another organisation's                                | `404` `inventory.unit_not_found`                                |                                                                           |                                                                                 |
| a retired unit                                                      | `201`; the figure moves and it stays off sale                   |                                                                           | right for writing off what is left                                              |
| a second click, or a retry after a lost answer                      | `201` again: **twice the stock**                                | 24 instead of 12                                                          | reload and compare before pressing again; then a line of −12 under `adjustment` |
| a unit that is not counted                                          | `201`; the figure moves and still decides availability          |                                                                           | turn counting on                                                                |
| what it cost                                                        | not asked here                                                  |                                                                           | the import carries cost (15-data-support)                                       |

**What else changes.** No audit row: the line is its own record. The stock reports' cached answers are dropped. The
waitlist sweep finds the stock within a minute ([waitlist](back-in-stock-waitlist.md)). The public page follows within
its own minute.

**Order and time.** The balance is moved in the database, not read and written back, so two deliveries at once both
count. A sale in the same instant either sees the stock or does not. A correction made while a stocktake is open may
be counted twice ([stocktakes](stocktakes.md)).

**Can it be taken back.** No line is ever edited. A line the other way puts the figure right, and both stay.

### J3. Say how few is too few

**Where they are.** The unit's row, "Thresholds".

1. Two numbers: warn me at (`lowStockThreshold`), stop selling at (`stopSellThreshold`) →
   `PATCH /admin/inventory/units/{id}/thresholds`; `null` clears one → `200`.

**Result.** At or under the first, the unit is in the low list and, where the alert is on, in an alert. At or under the
second, nobody can hold or buy it, though the page may still say in stock: the shop keeps the last ones.

**If, and else.**

| What is different                          | The answer                                                       | What the person sees                                                 | What they can do next            |
| ------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------- |
| stop above low, against what is stored too | `422` `stopSellThreshold`, `inventory.stop_sell_above_low_stock` |                                                                      | raise the other in the same save |
| neither in the body, a minus, a fraction   | `400`                                                            |                                                                      |                                  |
| unknown unit                               | `404` `inventory.unit_not_found`                                 |                                                                      |                                  |
| a retired unit                             | `200`                                                            | has no effect                                                        |                                  |
| two people set one each, at once           | both `200`                                                       | the pair may break the rule, as each was checked against the old one |                                  |

**What else changes.** Audit with both sides. The alert `commerce.stock.low` goes out from a sweep every six hours,
once per unit per day (UTC), and again each day it stays low. It looks at every organisation, and at units that are
not counted.

**Order and time.** The stop is part of the very write that holds or sells, so two buyers never both take the last
allowed one. Stock coming back is never refused by it. Raising the stop does not undo a hold already given.

**Can it be taken back.** Set it back.

### J4. Make the reasons the shop's own

**Where they are.** Inventory → Reasons.

1. `GET /admin/inventory/reasons?includeInactive=true` → all, by kind, then order, then key.
2. "Water damage" under written off → `POST /admin/inventory/reasons`
   `{kind: "written_off", key: "water_damage", name: "Water damage"}` → `201`.
3. Rename, reorder, switch off → `PATCH /admin/inventory/reasons/{id}` → `200`. A system reason may be renamed.
4. Remove one made by mistake → `DELETE /admin/inventory/reasons/{id}` → `204`.

**Result.** The picker of J2 has it. The kind never changes, so the reports stay true.

**If, and else.**

| What is different                    | The answer                                      | What the person sees | What they can do next                |
| ------------------------------------ | ----------------------------------------------- | -------------------- | ------------------------------------ |
| a kind there is none of              | `422` `kind`, `inventory.movement_kind_unknown` |                      |                                      |
| capitals, spaces, a digit first      | `422` `key`, `inventory.reason_key_invalid`     |                      | the form makes the key from the name |
| the key exists, switched off or not  | `409` `inventory.reason_key_taken`              |                      | switch that one on                   |
| kind or key in an edit               | `400`                                           |                      | make another                         |
| switch a system reason off           | `409` `inventory.reason_system_required`        |                      | rename it                            |
| delete a system reason               | `409` `inventory.reason_system_required`        |                      |                                      |
| delete one any line names            | `409` `inventory.reason_in_use`                 | "used"               | switch it off                        |
| unknown id; a second click on delete | `404` `inventory.reason_not_found`              | gone already         | reload                               |
| an unknown `?kind` on the list       | `200`, empty                                    |                      |                                      |
| two people make one key at once      | the second `500`                                |                      | reload: it is there                  |

**What else changes.** Audit `StockReasonWrite`. Reasons belong to the whole instance: every organisation's picker
changes. Names are one text, not one per language.

**Order and time.** Switching one off while somebody has the form open refuses their line. A line written between the
delete's question and its write keeps the reason: the database refuses, as `500`.

**Can it be taken back.** Switch on again. A deleted one is made again with the same key.

## Seen as a product

1. **Found:** [src/repositories/cart/reservation.repository.ts:242-275] a sale sets the whole unit to `sold` and
   writes one out, whatever its quantity and whatever the line's: after the first of five sells, four are in the
   ledger and none can be bought until somebody records another movement, which brings it back. An order line of
   three writes one out [src/services/order/workflow/effects.ts:210; src/services/order/order-edit.service.ts:341].
   A hold does the same to the whole unit, while the file's own heading says a counted unit may be held by several carts at once (:35). Nothing else in `src` puts it back: only a movement, a stocktake that differs, or a cancelled sale.
2. **Found:** [src/services/commerce/ops-alerts.service.ts:175-181] the low-stock warning ignores `tracksQuantity`, so a
   unit nobody counts can be reported low every day.
3. **Found:** [src/services/inventory/stock-adjust.service.ts:35] only two kinds are kept from an operator, so
   `stocktake`, `opening_balance` and `reconciliation` lines can be written by hand and read as the system's.
4. **Found:** [src/services/inventory/reason-admin.service.ts:76-79] ask, then write: the loser of a race is `500`;
   the same at delete (:132-138).
5. There is no screen of a unit's own lines: no operation lists movements. The ledger is seen only in reports and
   exports (15-data-support), so the answer to "why is this 3?" is not where the question is asked.
6. A movement is the one write here where a second press does lasting harm and nothing guards it. A client key, or
   the expected balance in the body, would.
7. The audit page shows no stock movement. Whoever looks there for "who took ten" finds nothing.
8. Reason names have one language in a two-language shop.
9. Works well: the figure and the line are one write; below nought rolls back whole; stop-sell is in the sale's own
   statement.
10. To decide: a threshold per product or type (one unit at a time today); who is told of low stock, and for which
    organisation.

## Operations told here

| Operation                                      | Journey | Scenario document                                                                                  |
| ---------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/inventory/units`                   | J1      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_units.md)                 |
| `POST /admin/inventory/units/{id}/movements`   | J2      | [scenario](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_units_id_movements.md)   |
| `GET /admin/inventory/units/{id}/movements`    | J2      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_units_id_movements.md)    |
| `GET /admin/inventory/kinds`                   | J2      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_kinds.md)                 |
| `PATCH /admin/inventory/units/{id}/thresholds` | J3      | [scenario](../../endpoints/scenarios/admin-inventory/PATCH_admin_inventory_units_id_thresholds.md) |
| `GET /admin/inventory/reasons`                 | J4      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_reasons.md)               |
| `POST /admin/inventory/reasons`                | J4      | [scenario](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_reasons.md)              |
| `PATCH /admin/inventory/reasons/{id}`          | J4      | [scenario](../../endpoints/scenarios/admin-inventory/PATCH_admin_inventory_reasons_id.md)          |
| `DELETE /admin/inventory/reasons/{id}`         | J4      | [scenario](../../endpoints/scenarios/admin-inventory/DELETE_admin_inventory_reasons_id.md)         |
