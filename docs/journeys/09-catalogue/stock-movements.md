# Stock movements

Every change to how many there are is a line in a ledger that is never edited: so many came in, or went out, at this
moment, for this reason, by this person. The figure on the shelf is the sum of the lines. A stock keeper records the
lines that no sale and no claim writes for them, moves stock from one location to another, says how few is too few, and
decides what the reasons are called.

## Who, and what must be true first

- **Making, changing or removing a reason is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Actors.** An operator with `inventory.view` to look (the locations included); `inventory.config` to record stock,
  move it between locations, set thresholds and edit reasons and locations. The system: each sale, cancelled sale, claim, stocktake and import writes its own lines.
- **Records.** A unit ([variants and units](variants-and-units.md)); an active reason; a default stock location, which
  the install gives every organisation [src/services/inventory/reference-data.ts]. A transfer needs a second location of
  the same organisation, and no operation makes one: J5.
- **Settings.** `commerce_stock_low_alert` (off until set to exactly `true`) sends the low-stock warning;
  `commerce_stock_drift_alert` (off unless set) the warning that a figure and its ledger disagree. Both are declared in
  the commerce group [src/services/settings/read-setting-specs.ts], so the settings screen offers them (04-instance).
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
  SALE["Sale: the line's quantity out"] --> LED["The ledger"]
  BACK["Cancelled sale: the same back in"] --> LED
  ST["Stocktake close"] --> LED
  IMP["Import"] --> LED
  M --> LED
  T["POST /admin/inventory/transfers"] -->|"one out of A, one in to B, under transfer"| LED
  T -->|"A holds too few, or A is B: 422"| X
  ON --> W["Waitlist, within a minute"]
  LED --> LOW["Low-stock warning, four times a day at most once per unit"]
```

Six kinds, fixed in the code, and reasons under each. `GET /admin/inventory/kinds` says which way each goes and
what it means, in the reader's language. A reason is shown by its `label`: the shipped name in the reader's
language, or the operator's own word once they renamed it; `name` is what is stored and edited (#212).

| Kind                   | Way    | Who writes it                    | Reasons that come with the system                                                           |
| ---------------------- | ------ | -------------------------------- | ------------------------------------------------------------------------------------------- |
| `stock_in`             | in     | operator, import                 | `opening_balance`, `delivery`                                                               |
| `sold_out`             | out    | a sale only                      | `sale`                                                                                      |
| `returned_in`          | in     | a cancelled sale or a claim only | `sale_cancelled`, `customer_return`                                                         |
| `returned_to_supplier` | out    | operator, import                 | `faulty_to_supplier`                                                                        |
| `written_off`          | out    | operator, import                 | `damaged`, `lost`, `stolen`                                                                 |
| `adjustment`           | either | operator, stocktake, transfer    | `correction` (the operator's), `reconciliation`, `stocktake`, `cost_correction`, `transfer` |

**What else it tells.** When what a published product's unit offers changes (in stock, reserved, sold, or no longer
on sale), `commerce.unit.availabilityChanged` is stated within a minute, whatever wrote the unit: a movement, a
threshold, a hold, a sale, a variant made or retired, a file. It names the product's page and the units, and never a
quantity; a piece held and released within the minute says nothing (#295,
[webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. See what is low and what is gone

**Where they are.** Monday morning, the Inventory screen.

1. `GET /admin/inventory/units?stock=low` → units at or under their own low-stock threshold, emptiest first, each
   with its product's title. `stock=out` → units that are counted and have none.
2. They search for a code or part of a title in any language → `q=`. They sort by `quantity`, `code` or
   `createdAt`, and turn pages. `locationId=` leaves the units that location holds, each with `quantityAtLocation`,
   the figure there (#358): what must be moved before a location is retired.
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
   `GET /admin/inventory/kinds` to group them under each kind's `label` and to know the sign. The form asks "how many" and puts the minus itself
   where the kind goes out.
2. Twelve arrived → `POST /admin/inventory/units/{id}/movements`
   `{quantity: 12, reasonKey: "delivery", note: "box 3 was open"}` → `201` and the unit with its new quantity. With
   more than one location, `stockLocationId` says where; left out, it is the default one.
3. The row shows it, and "on sale" if it was sold out.
4. "Why is this three?" → `GET /admin/inventory/units/{id}/movements`: every line of that unit, newest first, with its
   reason, its place (`location`), who wrote it (`null` for the system), what caused it, and `balance`, what all of them add up to. `reasonKey`
   and a range of dates narrow it. What the shop paid is not there.

**Result.** One line more, with who, when, how many and why. A unit whose quantity is counted (`tracksQuantity`) takes
its availability from the count and its holds: `sold` at nothing, `reserved` when all that is left is held, else
`in_stock`. Any other unit that was `sold` and now has some is `in_stock`; one that was `in_stock` and now has none is
`sold`; a `reserved` one stays (`settleAvailability`, src/services/inventory/stock-adjust.service.ts). The product is
the best of its units.

**If, and else.**

| What is different                                                               | The answer                                                                                                                              | What the person sees                                                      | What they can do next                                                           |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| nought, a fraction, beyond a million either way, a note over 500                | `400`                                                                                                                                   | the field                                                                 |                                                                                 |
| a delivery with a minus, a breakage without                                     | `422` `quantity`, `inventory.movement_sign_mismatch`                                                                                    | "this goes the other way"                                                 |                                                                                 |
| more out than there is                                                          | `422` `quantity`, `inventory.stock_below_zero`, `details.units` names the unit and the figure it would reach; nothing written           | "there are only 3"                                                        | count, then use an adjustment                                                   |
| more out than the place holds (the default one, when none is named)             | `422` `stockLocationId`, `inventory.location_holds_less`, `details.units` with the figure the place would reach; nothing written (#341) | "that shelf has only 2"                                                   | name the place it left (`stockLocationId`)                                      |
| a place of another organisation; a delivery to a retired one                    | `404` `inventory.location_not_found`; `409` `inventory.location_retired`                                                                |                                                                           | choose another                                                                  |
| an unknown reason, or one switched off since the form opened                    | `422` `reasonKey`, `inventory.reason_not_declared`                                                                                      |                                                                           | load the reasons again                                                          |
| `sale`, `customer_return` and the like                                          | `422` `reasonKey`, `inventory.reason_not_an_operators`                                                                                  | should not be in the picker: leave out kinds `sold_out` and `returned_in` | use an adjustment                                                               |
| `stocktake`, `opening_balance`, `reconciliation`, `cost_correction`, `transfer` | `422` `reasonKey`, `inventory.reason_written_by_documents`                                                                              | written by a document only (F-473)                                        | the picker should hide them; a correction is `correction`                       |
| no default stock location                                                       | `409` `inventory.no_default_location`                                                                                                   |                                                                           | **dead end** here                                                               |
| unknown unit, another organisation's                                            | `404` `inventory.unit_not_found`                                                                                                        |                                                                           |                                                                                 |
| a retired unit                                                                  | `201`; the figure moves and it stays off sale                                                                                           |                                                                           | right for writing off what is left                                              |
| a second click, or a retry after a lost answer, with an `Idempotency-Key`       | the first answer again, `Idempotent-Replayed: true`; nothing written                                                                    | 12                                                                        | the screen sends one key per press of "Record" (#95)                            |
| the same, without the header                                                    | `201` again: **twice the stock**                                                                                                        | 24 instead of 12                                                          | reload and compare before pressing again; then a line of −12 under `correction` |
| a unit that is not counted                                                      | `201`; the figure moves and still decides availability                                                                                  |                                                                           | turn counting on                                                                |
| what it cost                                                                    | not asked here                                                                                                                          |                                                                           | the import carries cost (15-data-support)                                       |

**What else changes.** No audit row: the line is its own record. The stock reports' cached answers are dropped. The
waitlist sweep finds the stock within a minute ([waitlist](back-in-stock-waitlist.md)). The public page follows within
its own minute.

**Order and time.** The balance is moved in the database, not read and written back, so two deliveries at once both
count. A sale in the same instant either sees the stock or does not. A correction made after a stocktake line was
counted and before the close is kept on top of the close's own correction ([stocktakes](stocktakes.md), J3).

**Can it be taken back.** No line is ever edited. A line the other way puts the figure right, and both stay.

### J3. Say how few is too few

**Where they are.** The unit's row, "Thresholds".

1. Two numbers: warn me at (`lowStockThreshold`), stop selling at (`stopSellThreshold`) →
   `PATCH /admin/inventory/units/{id}/thresholds`; `null` clears one → `200`.
2. A third, "at most per order" (`maxPerOrder`, 1 to 999), in the same save: the most one order may take of the
   unit. `null` clears it; none is the default. The shop's page says it (`maxPerOrder` on the variant, or on a
   product without variants), and the basket refuses more with `422 cart.max_per_order` naming the cap. It is a
   rule, not a stock figure: the shelf's count is never said.

**Result.** At or under the first, the unit is in the low list and, where the alert is on, in an alert. At or under the
second, nobody can hold or buy it, and the shop's pages read it `sold` (F-458): the shop keeps the last ones.

**If, and else.**

| What is different                          | The answer                                                       | What the person sees                                                 | What they can do next            |
| ------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------- |
| stop above low, against what is stored too | `422` `stopSellThreshold`, `inventory.stop_sell_above_low_stock` |                                                                      | raise the other in the same save |
| a cap of 0 or over 999                     | `400`                                                            |                                                                      |                                  |
| a cap lowered below what a basket holds    | `200`                                                            | that basket's checkout is `422 cart.max_per_order`                   | the buyer lowers the line        |
| neither in the body, a minus, a fraction   | `400`                                                            |                                                                      |                                  |
| unknown unit                               | `404` `inventory.unit_not_found`                                 |                                                                      |                                  |
| a retired unit                             | `200`                                                            | has no effect                                                        |                                  |
| two people set one each, at once           | both `200`                                                       | the pair may break the rule, as each was checked against the old one |                                  |

**What else changes.** Audit with both sides. The alert `commerce.stock.low` goes out from a sweep every six hours,
once per unit per day (UTC), and again each day it stays low. It looks at every organisation, and skips units that do
not count a quantity (F-472).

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
| two people make one key at once      | the second `409` `inventory.reason_key_taken`   |                      | reload: it is there                  |

**What else changes.** Audit `StockReasonWrite`. Reasons belong to the whole instance: every organisation's picker
changes. Names are one text, not one per language.

**Order and time.** Switching one off while somebody has the form open refuses their line. A line written between the
delete's question and its write keeps the reason: the database refuses, and the delete answers `409`
`inventory.reason_in_use`; a delete that another got to first answers `404` `inventory.reason_not_found`.

**Can it be taken back.** Switch on again. A deleted one is made again with the same key.

### J5. Move stock from one location to another

**Where they are.** A unit's row, "Move stock": two pickers, a quantity and a note.

1. The pickers → `GET /admin/inventory/locations` → `{locations: [{id, organizationId, key, name, isDefault}]}`, the
   default first, then by key: the locations of the organisations the operator's `inventory.view` reaches, and no
   other, since a transfer refuses a location of another organisation. Not paginated; experimental in the contract.
   What each holds → `GET /admin/inventory/units/{id}/locations` → `{productUnitId, locations: [{id, key, name,
isDefault, quantity}]}`: every location of the unit's own organisation, the empty ones with 0, each quantity summed
   from the ledger as the transfer sums its source [src/services/inventory/stock-location.service.ts]. A unit says its
   `organizationId`, so an operator who reaches several organisations offers the right one's locations.
2. Four from the shop floor to the store room → `POST /admin/inventory/transfers`
   `{productUnitId, fromLocationId, toLocationId, quantity: 4, note}` with an `Idempotency-Key` header → `201`
   `{transfer: {id, productUnitId, fromLocationId, toLocationId, quantity, balances: {from, to}}}`. `id` is the document
   both lines cite; `balances` is what each of the two locations holds of the unit afterwards.
3. The row's total does not move; the form shows the two balances.

**Result.** Two lines in the ledger, written together or not at all: −4 at the source and +4 at the destination, kind
`adjustment`, reason `transfer`, document type `stock_transfer`, one document id, the operator and the note
[src/services/inventory/stock-transfer.service.ts:99-118]. The unit's total, and so its availability and its product's,
do not change.

**If, and else.**

| What is different                                                    | The answer                                                                                          | What the person sees          | What they can do next                              |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------- |
| the same location twice                                              | `422` `toLocationId`, `inventory.transfer_same_location`; nothing is read                           | "two different locations"     | pick another                                       |
| the source holds less than the quantity                              | `422` `quantity`, `inventory.stock_below_zero`, `details.units` with the shortfall; nothing written | "there are only 3 here"       | move less, or record the stock there first (J2)    |
| the unit has ten, all of them at another location than the source    | the same `422`: the source's balance is the sum of its own lines, not the unit's total              |                               | pick the location that holds them                  |
| only the default exists                                              | the same one twice is `422`, two organisations' defaults are `404` `inventory.location_not_found`   | nothing to move to            | add a location first (J6)                          |
| the destination is retired                                           | `409` `inventory.location_retired`; stock may still leave a retired one                             | "no longer used"              | pick another, or bring it back (J6)                |
| nought, a fraction, over a million, a note over 500, a field missing | `400`                                                                                               | the field                     |                                                    |
| a unit that is unknown or of an organisation out of reach            | `404` `inventory.unit_not_found`                                                                    |                               | reload                                             |
| a location that is unknown, or not of the unit's own organisation    | `404` `inventory.location_not_found`, also where the operator reaches that other organisation       | "not found"                   | reload the pickers                                 |
| a retired unit                                                       | `201`: nothing checks it                                                                            |                               |                                                    |
| a unit whose pieces are counted one by one (serials)                 | `201`; the two lines name no piece                                                                  | which piece moved is not said | _unverified_ what a piece's own location then says |
| a second click, or a retry after a lost answer, with the same key    | the first answer, `Idempotent-Replayed: true`; nothing moves again                                  | one move                      |                                                    |
| the same key with another body                                       | `422` `idempotency.key_reused`                                                                      |                               | a new key for a new move                           |
| the repeat arrives while the first is still running                  | it waits up to 2 s for the first answer, else `409` `idempotency.in_progress`                       |                               | try again in a moment                              |
| a key under 16 or over 128 characters                                | `400` `idempotency.key_invalid`                                                                     |                               |                                                    |
| no key, pressed twice                                                | `201` twice: **eight moved**                                                                        | the balances say so           | a transfer of four back                            |
| no `inventory.config`; no `inventory.view` for the list              | `403`                                                                                               | hide the button               |                                                    |
| session gone                                                         | `401`                                                                                               |                               | sign in                                            |

**What else changes.** Audit `stock.transfer` on the unit, with the transfer's id, both locations and the quantity. It
is written after the transaction, and a failed audit write is not answered: the transfer passes no logger, so the
failure leaves no trace either (see "Seen as a product"). The stock reports' cached answers are dropped, as for any line. No
event, no waitlist sweep: the total did not change.

**Order and time.** The unit's row is locked while the source's balance is read, so of two transfers out of one
location that fit alone and not together, one is refused [src/services/inventory/stock-transfer.service.ts:75-97]. A
sale after it is taken from the default location while that one holds enough, else from the one that holds most, and a
return goes back to where its sale took it; a recorded delivery goes where the operator says, the default when they say
nothing (`locationFor`, src/services/inventory/ledger.ts; "Seen as a product", 12).
A kept `Idempotency-Key` is remembered `security_idempotency_retention_days` (7 by default); a repeat after that runs
again.

**Can it be taken back.** A transfer the other way. No line is edited; both pairs stay, under two document ids.

### J6. Add a place to keep stock, rename it, stop using it

**Where they are.** The stock settings of the organisation they act in, "Locations".

1. A store room → `POST /admin/inventory/locations` `{key: "store-room", name: "Store room"}` → `201` `{location}`.
   The key is what an import names it by, and is chosen once.
2. A better name → `PATCH /admin/inventory/locations/{id}` `{name}` → `200`.
3. It closes → the same with `{retired: true}` → `200`, `retiredAt` set. It leaves the pickers; the list shows it with
   `?includeRetired=true`. `{retired: false}` brings it back.

**Result.** A location a transfer moves stock into, or no longer. Every line that names it says so still: a location
is never deleted [src/services/inventory/stock-location.service.ts].

**If, and else.**

| What is different                                           | The answer                                                       | What the person sees      | What they can do next               |
| ----------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------- | ----------------------------------- |
| The organisation has the key, a retired location's included | `409` `inventory.location_key_taken`                             | on the key                | another key, or bring that one back |
| A key with capitals or spaces, an empty name                | `400`                                                            | on the field              | correct it                          |
| It still holds stock of any unit                            | `409` `inventory.location_holds_stock`, `details.units` how many | "3 items are still there" | move them first (J5)                |
| It is being counted                                         | `409` `inventory.location_being_counted`                         | refused                   | close the count                     |
| It is the default one                                       | `409` `inventory.location_is_the_default`                        | refused                   | it may be renamed                   |
| Another organisation's                                      | `404` `inventory.location_not_found`                             | not found                 | -                                   |
| No `inventory.config`                                       | `403`                                                            | hide the buttons          | -                                   |

**What else changes.** Audit `stock_location.write` on the location: `operation`, and for a change what it was and
what it is. A change that changes nothing writes none.

**Order and time.** Stock being written into a location as it is retired is waited for, and then refuses the
retirement. A correction of an old line may put stock back in a retired location: it is shown among the unit's
locations then, and may be moved out.

**Can it be taken back.** A retirement, yes. A location cannot be removed, and its key cannot change.

## Seen as a product

1. **Fixed (F-092):** a unit with `tracksQuantity` is held and sold by quantity: the counted-unit paths in
   `src/repositories/cart/reservation.repository.ts` (`sellCounted`, `returnCounted`, `settleCountedUnit`) lock the
   unit's row, move the line's quantity, and set availability from what is left and held.
2. **Fixed (F-472):** the low-stock sweep skips units with `tracks_quantity` false (`sweepLowStock`,
   `src/services/commerce/ops-alerts.service.ts`).
3. **Fixed (F-473):** the reasons a document writes (`stocktake`, `opening_balance`, `reconciliation`,
   `cost_correction`, `transfer`) are refused on a hand-written line [src/services/inventory/stock-adjust.service.ts:45-51].
4. **Fixed (F-474):** the loser of two creates of one key is `409` `inventory.reason_key_taken`; a delete that loses to
   a new line is `409` `inventory.reason_in_use`, and one that loses to another delete `404`
   `inventory.reason_not_found` (`src/services/inventory/reason-admin.service.ts`).
5. A unit's own lines are listed (`GET /admin/inventory/units/{id}/movements`, J2), and what each location holds of
   it (`GET /admin/inventory/units/{id}/locations`, J5). What one location holds of every unit is the stock
   list with `locationId` (J1).
6. A movement and a transfer are the writes here where a second press does lasting harm. Both take an optional
   `Idempotency-Key`; a screen that does not send one is unguarded. The expected balance in the body would guard a
   client that forgets.
7. The audit page shows no stock movement. Whoever looks there for "who took ten" finds nothing.
8. Reason names have one language in a two-language shop.
9. Works well: the figure and the line are one write; below nought rolls back whole; stop-sell is in the sale's own
   statement.
10. To decide: a threshold per product or type (one unit at a time today); who is told of low stock, and for which
    organisation.
11. **Fixed (#341):** an operator adds a stock location, renames it, retires it and brings it back (J6); an
    instance had only the default one of each organisation, so no transfer could succeed. An import still names a
    location by key and makes none [src/services/import/definitions/stock-movements.import.ts:171-185].
12. **Fixed (#341, #356):** a write-off or a correction at the desk that names no place is taken from the default one
    only while that one holds it, else 422 `inventory.location_holds_less`; `stockLocationId` names another
    (`assertLocationHolds`, src/services/inventory/stock-adjust.service.ts). A sale takes from a place that holds the
    pieces, the default one when it holds enough, else the one that holds most; a cancelled sale and a customer's
    return go back to the place the latest sale not yet given back took them from, or to the default when that place
    is retired. Each movement says its place (`locationFor`, src/services/inventory/ledger.ts). A hold moves nothing,
    so it names none. Where no single place holds what one sale takes, it is still the default that goes below nought.
13. **Fixed (#341):** a failed write of the transfer's audit row is logged, as that of any row whose caller hands no logger (`recordAudit`, src/services/audit/audit.service.ts).
14. To decide: a location screen (make, rename, retire), before transfers are offered.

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
| `GET /admin/inventory/locations`               | J5      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_locations.md)             |
| `POST /admin/inventory/locations`              | J6      | [scenario](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_locations.md)            |
| `PATCH /admin/inventory/locations/{id}`        | J6      | [scenario](../../endpoints/scenarios/admin-inventory/PATCH_admin_inventory_locations_id.md)        |
| `GET /admin/inventory/units/{id}/locations`    | J5      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_units_id_locations.md)    |
| `POST /admin/inventory/transfers`              | J5      | [scenario](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_transfers.md)            |
