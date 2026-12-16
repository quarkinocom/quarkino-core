# Stocktakes

Somebody walks along the shelves with a scanner and writes down what is there. The stocktake holds what the system
believed at the start, what was found, and what moved in between, and its close puts the figures right in one go. The
shop goes on selling meanwhile.

## Who, and what must be true first

- **Actors.** Whoever opens (`stocktake.create`), whoever counts or gives up (`stocktake.edit`), whoever looks
  (`stocktake.list`, `stocktake.view`) and whoever signs it off (`stocktake.process`). `stocktake:manage` holds all but
  the sign-off; `stocktake_review:manage` holds the sign-off alone.
- **Records.** Units whose quantity is counted (`tracksQuantity`) and that are not retired, in the operator's acting
  organisation. The reason `stocktake`, a system one.
- **Switch, settings.** None.
- **Screen.** Under `inventory` ([screens](../../admin-panel/screens.md)). These operations are experimental in the
  contract.

## The map

```mermaid
stateDiagram-v2
  [*] --> OPEN: POST /admin/inventory/stocktakes
  OPEN --> OPEN: PUT counts, as often as needed
  OPEN --> COMPLETED: complete, one adjustment per differing line
  OPEN --> OPEN: complete refused, a figure would fall below nought
  OPEN --> ABANDONED: abandon, nothing adjusted
  COMPLETED --> [*]
  ABANDONED --> [*]
```

## Journeys

### J1. Open a count

**Where they are.** Inventory → Stocktakes.

1. `GET /admin/inventory/stocktakes` → newest first, filtered by `state` or by the days they were opened. An open one
   by a colleague is on top: the screen asks "go on with that one?"
2. New → whole shop, or a chosen list of units → `POST /admin/inventory/stocktakes`
   `{note: "back room", productUnitIds: […]}` (up to 500; left out means every counted unit) → `201`, `OPEN`.
   Each unit's figure is written on its own line at this moment.

**Result.** A list to walk with.

**If, and else.**

| What is different                                                    | The answer                                                     | What the person sees         | What they can do next                           |
| -------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------- | ----------------------------------------------- |
| nothing to count: no unit is counted, or none of the named ones      | `422` `productUnitIds`, `inventory.stocktake_nothing_to_count` | "switch counting on first"   | [variants and units](variants-and-units.md), J3 |
| over 5,000 units                                                     | `422` `productUnitIds`, `inventory.stocktake_too_many`         |                              | name them, 500 at a time                        |
| an empty list, 501, one twice                                        | `400`                                                          |                              |                                                 |
| some of the named are not counted, retired or another organisation's | `201`, without them, unsaid                                    | fewer lines than were chosen | compare the total with the choice               |
| another is open over the same units                                  | `201`                                                          | two open counts              | see _Seen as a product_ 1                       |
| lost answer, second click                                            | two open stocktakes                                            |                              | abandon one (J4)                                |
| acting with a reach over all organisations                           | only the acting organisation's units                           |                              |                                                 |

**What else changes.** Audit `StocktakeOpened`. No stock moves and nothing is held back from sale.

**Order and time.** A unit made after the opening is not in it.

**Can it be taken back.** Abandon it (J4).

### J2. Count

**Where they are.** In the aisle with a tablet.

1. `GET /admin/inventory/stocktakes/{id}` → state, who opened it, progress.
2. `GET /admin/inventory/stocktakes/{id}/lines?counted=false` → what is left, by page. The line has what the system
   expects; whether to show it to the counter is the screen's choice (a blind count hides it).
3. They scan a shelf → `PUT /admin/inventory/stocktakes/{id}/counts` with up to 200
   `{productUnitId, countedQuantity, note}` → `200`, `recorded` and the progress. The tablet sends in small batches
   and keeps what is not yet answered.
4. They doubt one and count again → the same call; the last figure stands.

**Result.** The lines carry what was found and when.

**If, and else.**

| What is different                                     | The answer                                                                                    | What the person sees   | What they can do next                                                                          |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------- |
| a unit that is not on the list, one among two hundred | `422` `productUnitId`, `inventory.stocktake_line_not_in_count`; **none of the batch is kept** | which one is not said  | halve the batch until it passes: send small batches                                            |
| a minus, a fraction, 201 counts                       | `400`                                                                                         |                        |                                                                                                |
| somebody closed or abandoned it meanwhile             | `409` `inventory.stocktake_not_open`                                                          | "this count is closed" | the figures on the tablet go nowhere: **dead end**; open another for those shelves             |
| no such stocktake, another organisation's             | `404` `inventory.stocktake_not_found`                                                         |                        |                                                                                                |
| no network in the cellar                              | nothing sent                                                                                  | the tablet's queue     | sending the same batch twice is harmless, except that the moment of the count is the later one |
| a recount without the note                            | the old note is gone                                                                          |                        | send it again                                                                                  |
| counted the wrong shelf                               | no way to make a line uncounted                                                               |                        | count it properly                                                                              |
| session expired in the aisle                          | `401`                                                                                         |                        | sign in; keep the queue                                                                        |
| two people count one shelf                            | the last one stands, unsaid                                                                   |                        | divide the shelves                                                                             |

**What else changes.** Audit `StocktakeCounted` per batch. No stock moves.

**Order and time.** A count and the close take the same row: a count is in the close or is refused, never half. What
moved **after** a line's count is left out when the line is judged, so the moment of the last `PUT` matters: a batch
kept on a tablet and sent an hour after the counting takes a sale of that hour for something the counter saw.

**Can it be taken back.** Count again; or abandon.

### J3. Sign it off

**Where they are.** The reviewer, with the finished count open.

1. `GET /admin/inventory/stocktakes/{id}/lines?counted=true`, and the uncounted ones beside them.
2. "Close and correct 14 figures" → `POST /admin/inventory/stocktakes/{id}/complete` → `200`, `COMPLETED`, how many
   lines were counted and adjusted.

For each counted line: the correction is what was found, less what was expected at the opening and what moved between
the opening and the count. Nought writes nothing. Anything else is one line in the ledger, kind `adjustment`, reason
`stocktake`, carrying the stocktake's id and "counted 9, expected 12". Then the unit is put on or off sale as any
movement does.

**Result.** The figures are what was found, plus or less what sold since. Uncounted shelves are untouched.

**If, and else.**

| What is different                                                                       | The answer                                                                                     | What the person sees                   | What they can do next               |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------- |
| a correction would put a figure below nought (sold since the count more than was found) | `422` `countedQuantity`, `inventory.stock_below_zero`; **nothing** is corrected, it stays open | which line is not said                 | recount the low ones                |
| already closed or abandoned; a second click; a retry after a lost answer                | `409` `inventory.stocktake_not_open`                                                           | looks like a failure, may be a success | load it: if `COMPLETED`, it was you |
| nothing was counted                                                                     | `200`, `COMPLETED`, nothing adjusted                                                           | an empty close                         | the screen should ask               |
| a reviewer with only `stocktake_review:manage`                                          | `403` on the reading, `200` on the close                                                       | signs unseen                           | give the reading too                |
| no such stocktake                                                                       | `404` `inventory.stocktake_not_found`                                                          |                                        |                                     |
| five thousand lines                                                                     | one transaction, up to two minutes                                                             | wait                                   | if the connection drops, load it    |

**What else changes.** Audit `StocktakeCompleted`. Stock reports refreshed. Units found empty go off sale, units found
full come on, and the waitlist hears within a minute. A unit marked `sold` whose count agrees with its figure stays
`sold`: nothing is written, so nothing puts it back.

**Order and time.** One close of two at once wins. It all happens or none of it. A sale during the close waits for the
row and then goes on. A manual correction made between the count and the close is **not** seen: the close corrects the
same difference again.

**Can it be taken back.** No. Each wrong correction is put right by hand ([stock movements](stock-movements.md), J2).

### J4. Give up

**Where they are.** Any open count. The counter may do it: it needs `stocktake.edit`, not the sign-off.

1. "Abandon" → `POST /admin/inventory/stocktakes/{id}/abandon` → `200`, `ABANDONED`. Nothing is corrected; the counts
   stay readable.

**Result.** It is closed for good and changed nothing.

**If, and else.** Closed or abandoned already, or a second click: `409` `inventory.stocktake_not_open`. Unknown:
`404` `inventory.stocktake_not_found`. No question is asked, though three hours of counting may be in it: the screen
must ask.

**What else changes.** Audit. `completedAt` stays empty, so "closed on" must be read from the state's own audit row.

**Order and time.** An abandon and a close at once: one wins, the other is `409`.

**Can it be taken back.** No. The counts cannot be carried into a new stocktake.

## Seen as a product

1. **Found:** [src/services/inventory/stocktake.service.ts:242, :319-330] two open counts of the same shelf each
   correct the same difference: both expect 10, both find 8, both write −2, and the shelf says 6. The same for a
   correction recorded by hand between the count and the close. Only movements before the count are subtracted, and an
   adjustment is as much a movement as a sale. Nothing refuses a second open count.
2. **Found:** [src/services/inventory/stocktake.service.ts:276-278] the refusal below nought names no line, in a close
   of up to 5,000; and (:149-153) the refusal of a batch names no unit.
3. **Found:** [src/services/inventory/stocktake.service.ts:78-90] ids that cannot be counted are dropped at the
   opening without a word.
4. **Found:** [src/services/inventory/stocktake.service.ts:135] the moment of a count is the server's when it arrives.
   A tablet that was offline cannot say when it counted.
5. `reconcileSerial` exists (a piece found that the books say is sold) and has no route and no caller: a stocktake
   counts quantities only.
6. Missing: take a line back, a location, a blind-count flag, print the list, carry counts over, reopen.
7. `stocktake_review:manage` closes without seeing. Decide whether it should hold `stocktake.view`.
8. Counting is off on every new unit, so the first stocktake of most shops answers "nothing to count".
9. Works well: an uncounted shelf is never emptied; a close is whole or nothing; counts and close cannot cross.

## Operations told here

| Operation                                        | Journey | Scenario document                                                                                    |
| ------------------------------------------------ | ------- | ---------------------------------------------------------------------------------------------------- |
| `GET /admin/inventory/stocktakes`                | J1      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_stocktakes.md)              |
| `POST /admin/inventory/stocktakes`               | J1      | [scenario](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_stocktakes.md)             |
| `GET /admin/inventory/stocktakes/{id}`           | J2      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_stocktakes_id.md)           |
| `GET /admin/inventory/stocktakes/{id}/lines`     | J2      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_stocktakes_id_lines.md)     |
| `PUT /admin/inventory/stocktakes/{id}/counts`    | J2      | [scenario](../../endpoints/scenarios/admin-inventory/PUT_admin_inventory_stocktakes_id_counts.md)    |
| `POST /admin/inventory/stocktakes/{id}/complete` | J3      | [scenario](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_stocktakes_id_complete.md) |
| `POST /admin/inventory/stocktakes/{id}/abandon`  | J4      | [scenario](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_stocktakes_id_abandon.md)  |
