# Serials and warranty

Some goods are pieces, each with a number engraved on it. A shop wants to know where one piece went; somebody offered
one second-hand wants to know whether it is real; a buyer wants its cover on record. Three people ask about one number,
and are told very different amounts.

## Who, and what must be true first

- **Actors.** An operator with `inventory.view`. Anybody, for the public check. A buyer, signed in or not, for the
  warranty.
- **Records.** A piece exists only by the stock import (15-data-support): no screen makes or edits one. It is
  `AVAILABLE`, `RESERVED`, `SOLD` or `WITHDRAWN`. A sale marks the piece held, else the oldest on the shelf, as sold,
  and a cancelled sale takes it back [src/repositories/cart/reservation.repository.ts].
- **Settings.** `inventory_serial_verification_enabled`, off unless exactly `true`;
  `inventory_serial_verification_fields`, a comma list out of `productTitle`, `condition`, `acquiredAt`, `state`.
  Neither is declared, so both must be created by hand under their exact names (04-instance). `warranty_months`,
  declared and public, 12 unless set, per organisation.
- **Switch.** `catalog`; off, the two public calls are `404`.
- **Storefront.** A number is unique inside one organisation. `X-Storefront-Key` says which; none means the root one.

## The map

```mermaid
flowchart TD
  I["Stock import"] --> P["A piece: AVAILABLE"]
  P -->|"sale"| S["SOLD, named on the stock movement"]
  S -->|"sale cancelled"| P
  A["GET /admin/inventory/items/{serial}"] --> ALL["State, condition, cost, note, orders"]
  V["GET /inventory/verify/{serial}"] -->|"on, and known"| SOME["The number, and the fields the shop chose"]
  V -->|"off, or unknown"| N["404, always the same"]
  S --> W["POST /inventory/warranty/register"]
  W -->|"number and order belong together"| C["Cover from the day it was paid"]
  W -->|"anything else"| R["422, always the same"]
```

## Journeys

### J1. The telephone rings: "I have one of yours, number …"

**Where they are.** Inventory, a search box for a serial.

1. They type it → `GET /admin/inventory/items/{serial}` → its state, condition, when it was acquired, what it cost, the
   note, its unit, and the order lines that name it, with number and date (none, as built: _Seen as a product_ 1).
2. From the order they would reach the buyer (11-order-desk); until the line names the piece, they search orders by product.
3. If the buyer registered cover, `GET /admin/inventory/items/{serial}/warranty` → who registered it (`email`), against which order (`orderId`), the period (`startsAt`, `endsAt`, `months`) and when (`registeredAt`). The piece is found as in step 1, inside the caller's reach; a piece nobody registered is `404 inventory.warranty_not_found`, and so is a serial outside the reach. The cost is not on it.

**Result.** Whether it was sold or should be on the shelf.

**If, and else.**

| What is different                                            | The answer                                     | What the person sees                | What they can do next                     |
| ------------------------------------------------------------ | ---------------------------------------------- | ----------------------------------- | ----------------------------------------- |
| unknown, another organisation's, other capitals, part of it  | `404` `inventory.item_not_found`               | "no such piece": the match is exact | type it as engraved                       |
| empty, or over 128 characters                                | `400`                                          |                                     |                                           |
| reach over all organisations, and two of them use the number | one of them, whichever comes first             | no word on whose it is              | **dead end**: the other cannot be reached |
| may look at stock, and not at costs                          | `200` with the cost, and no currency beside it | a number in minor units             | see _Seen as a product_                   |

**What else changes.** Nothing; the look is not audited.

**Order and time.** A sold piece brought back is `AVAILABLE` and still shows the old line.

**Can it be taken back.** Nothing to take back.

### J2. Is it genuine?

**Where they are.** The shop's "check a number" page, without an account.

1. They type the number → `GET /inventory/verify/{serial}` → `200` with the number and only the fields the shop chose;
   or `404`.
2. The page says "one of ours: <title>", or "we cannot confirm this number".

**Result.** A yes, or a refusal that means nothing about why.

**If, and else.**

| What is different           | The answer                                               | What the person sees               | What they can do next                                                                                                     |
| --------------------------- | -------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| unknown; or checking is off | `404` `inventory.serial_not_verified`, the same for both | "cannot confirm"                   | write to the shop. With checking off a genuine piece reads as a fake: the page should not exist then, and cannot find out |
| on, and no fields chosen    | `200`, the number alone                                  | "one of ours", and no more         |                                                                                                                           |
| the product was deleted     | `200` without the title                                  |                                    |                                                                                                                           |
| more than 20 a minute       | `429`                                                    | wait                               |                                                                                                                           |
| a title in another language | the title of the oldest translation, whatever was asked  |                                    |                                                                                                                           |
| the wrong storefront's page | `404`                                                    | a genuine piece of the sister shop |                                                                                                                           |

**What else changes.** Nothing. `Cache-Control: private, max-age=60`: after the shop switches a field off, the
visitor's own browser may show it for a minute.

**Order and time.** Cost can never be chosen: the code's list has no such field.

**Can it be taken back.** Nothing to take back.

### J3. Register the warranty

**Where they are.** The buyer at home, with the box and the order's e-mail.

1. A form: the number, the order's reference, an e-mail → `POST /inventory/warranty/register` → `201`
   `{serial, coverStartsAt, coverEndsAt, months}`.
2. The page shows the dates. Nothing is sent by e-mail: the page should offer to print.

**Result.** The piece has cover on record from the day the order was paid, however late they register. That is what
the code is for; as it stands nobody gets here, see _Seen as a product_ 1.

**If, and else.**

| What is different                                                                                                        | The answer                                                         | What the person sees          | What they can do next                                                        |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ----------------------------- | ---------------------------------------------------------------------------- |
| no such number; no such order; not paid; cancelled; that piece not on that order; registered already with another e-mail | `422` `serial`, `inventory.warranty_not_verified`, one for all     | "we could not match these"    | check both; then write to the shop, which has no screen for it: **dead end** |
| the same again with the same e-mail, a second click                                                                      | `201`, the same dates                                              | success                       |                                                                              |
| two presses at the very same moment, the first time                                                                      | one `201`; the other may be `500`                                  | an error, though it worked    | press again: `201`                                                           |
| over 20 tries in an hour on numbers that begin with the same four characters, by anybody                                 | `422` `serial`, `inventory.warranty_too_many_attempts`             | "try later"                   | wait an hour; a stranger's tries count against the honest buyer              |
| the counter's store is down                                                                                              | the same `422`                                                     |                               | later                                                                        |
| over 10 in ten minutes from one address                                                                                  | `429`                                                              |                               |                                                                              |
| a malformed e-mail, something missing                                                                                    | `400`                                                              | the field                     |                                                                              |
| the session ran out                                                                                                      | registered as a guest                                              |                               |                                                                              |
| the order does not name the piece, which no sale does today                                                              | `422` `serial`, `inventory.warranty_not_verified`                  | the refusal of a wrong number | nothing: **dead end** for every buyer                                        |
| part-refunded or returned                                                                                                | `201`: the order still has its payment date, _unverified_ by a run |                               |                                                                              |

**What else changes.** A row with the e-mail, the account if there is one, and the order. No audit, no mail, no event.
It is in the person's privacy export.

**Order and time.** `warranty_months` is read at the registration and kept: a change later does not touch it.

**Can it be taken back.** Not by anybody: there is no edit, transfer or removal, though the code has an operator's read.

## Seen as a product

1. **Found:** [src/services/inventory/warranty.service.ts:161-165] the registration asks for an order line that names
   the piece, and nothing in `src` writes a piece on an order line: the sale marks the piece `SOLD` and names it on the
   stock movement only [src/repositories/cart/reservation.repository.ts:262-275], and no hold names one either. So as
   built every registration is refused with `422`, and J1 shows no orders for any piece. The tests write the column
   themselves. Searched for in the whole of `src`; not run.
2. **Found:** [src/services/inventory/warranty.service.ts:147-155, :200] the order's own e-mail is read and not
   compared. Whoever has the number and the order reference (both on the box's papers) registers it under any address,
   and the buyer is refused for good.
3. **Found:** [src/services/inventory/warranty.service.ts:194] the create is unguarded on a unique piece: a double
   submit likely answers `500`. _Unverified_ by a run.
4. **Found:** [src/services/inventory/warranty.service.ts:213, :238] the operator's reads have no route: the shop
   cannot see its own registrations.
5. **Found:** [src/services/inventory/verification.ts:162-163] with a reach over all organisations `findFirst` answers
   any of those that share a number. And `acquisitionCostMinor` is shown to whoever holds `inventory.view`, though cost
   has a permission of its own, and without a currency.
6. **Found:** [src/services/inventory/verification.ts:163] the scenario document of the [operator's lookup](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_items_serial.md) still says it ignores the organisation (its S7); the code
   narrows. That of the public check says root only; the code reads the storefront's
   [src/routes/inventory/verification.routes.ts:71].
7. **Fixed (F-217):** `inventory_serial_verification_enabled` (off) and `inventory_serial_verification_fields` (empty) are declared in [src/services/settings/read-setting-specs.ts], group `commerce`, so the settings screen offers them.
8. **Found:** [src/services/inventory/verification.ts:128-137] the scenario document
   [GET_inventory_verify_serial](../../endpoints/scenarios/inventory/GET_inventory_verify_serial.md) says a serial whose product is gone answers
   `404`; the code answers `200` without the title.
9. **Found:** [src/repositories/cart/reservation.repository.ts:301-307] a cancelled sale brings back whichever piece of
   the unit was sold or changed last, which need not be the one that buyer had.
10. No list of pieces, by unit or state; none can be withdrawn, corrected or added by hand.
11. The page cannot tell that checking is off; a public setting would let it hide itself.
12. Works well: refusals that say one thing; cover that does not grow by waiting; a cost no setting can publish.

## Operations told here

| Operation                                      | Journey | Scenario document                                                                                  |
| ---------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/inventory/items/{serial}`          | J1      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_items_serial.md)          |
| `GET /inventory/verify/{serial}`               | J2      | [scenario](../../endpoints/scenarios/inventory/GET_inventory_verify_serial.md)                     |
| `GET /admin/inventory/items/{serial}/warranty` | J1      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_items_serial_warranty.md) |
| `POST /inventory/warranty/register`            | J3      | [scenario](../../endpoints/scenarios/inventory/POST_inventory_warranty_register.md)                |
