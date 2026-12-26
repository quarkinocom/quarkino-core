# Serials and warranty

Some goods are pieces, each with a number engraved on it. A shop wants to know where one piece went; somebody offered
one second-hand wants to know whether it is real; a buyer wants its cover on record. Three people ask about one number,
and are told very different amounts.

## Who, and what must be true first

- **Actors.** An operator with `inventory.view`; what a piece cost also needs `inventory_cost.view`. Anybody, for the public check. A buyer, signed in or not, for the
  warranty.
- **Records.** A piece exists only by the stock import (15-data-support): no screen makes or edits one. It is
  `AVAILABLE`, `RESERVED`, `SOLD` or `WITHDRAWN`. A sale marks the piece held, else the oldest on the shelf, as sold,
  and writes it on the order's line; a cancelled sale gives back the piece that order sold
  [src/repositories/cart/reservation.repository.ts, `sellPieceToOrder`, `returnOrderPiece`].
- **Settings.** `inventory_serial_verification_enabled`, off unless exactly `true`;
  `inventory_serial_verification_fields`, a comma list out of `productTitle`, `condition`, `acquiredAt`, `state`, empty
  unless set. Both are declared in the commerce group, so the settings screen offers them (04-instance).
  `warranty_months`, declared and public, 12 unless set, per organisation.
- **Switch.** `catalog`; off, the two public calls are `404`.
- **Storefront.** A number is unique inside one organisation. `X-Storefront-Key` says which; none means the root one.

## The map

```mermaid
flowchart TD
  I["Stock import"] --> P["A piece: AVAILABLE"]
  P -->|"sale"| S["SOLD, named on the stock movement and the order line"]
  S -->|"sale cancelled"| P
  A["GET /admin/inventory/items/{serial}"] --> ALL["State, condition, note, orders; cost with inventory_cost.view"]
  V["GET /inventory/verify/{serial}"] -->|"on, and known"| SOME["The number, and the fields the shop chose"]
  V -->|"off, or unknown"| N["404, always the same"]
  S --> W["POST /inventory/warranty/register"]
  W -->|"number and order belong together"| C["Cover from the day it was paid"]
  W -->|"anything else"| R["422, always the same"]
```

## Journeys

### J1. The telephone rings: "I have one of yours, number …"

**Where they are.** Inventory, a search box for a serial.

1. They type it → `GET /admin/inventory/items/{serial}` → its state, condition, when it was acquired, the note, its
   unit, and the order lines that name it, with number and date. What it cost (`acquisitionCostMinor`, in `acquisitionCurrencyCode`, #348) is there only
   for a caller who also holds `inventory_cost.view`. A sale made before the line named its piece (F-214) shows no line.
2. From the order they reach the buyer (11-order-desk).
3. If the buyer registered cover, `GET /admin/inventory/items/{serial}/warranty` → who registered it (`email`), against
   which order (`orderId`), the period (`startsAt`, `endsAt`, `months`) and when (`registeredAt`). The piece is found as
   in step 1, inside the caller's reach; a piece nobody registered is `404` `inventory.warranty_not_found`; a serial
   outside the reach is `404` `inventory.item_not_found`, and one that several reachable organisations hold, none of
   them the acting one, is `409` `inventory.serial_in_several_organizations`. The cost is not on it.

**Result.** Whether it was sold or should be on the shelf.

**If, and else.**

| What is different                                            | The answer                                                                                               | What the person sees                | What they can do next                        |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------- |
| unknown, another organisation's, other capitals, part of it  | `404` `inventory.item_not_found`                                                                         | "no such piece": the match is exact | type it as engraved                          |
| empty, or over 128 characters                                | `400`                                                                                                    |                                     |                                              |
| reach over all organisations, and two of them use the number | the acting organisation's own piece; if it holds none, `409` `inventory.serial_in_several_organizations` | "in several organisations"          | act in the organisation meant, and ask again |
| may look at stock, and not at costs                          | `200` without `acquisitionCostMinor`                                                                     | no cost                             | ask for `inventory_cost.view`                |
| may look at costs too                                        | `200` with the cost, and no currency beside it                                                           | a number in minor units             |                                              |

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

**Result.** The piece has cover on record from the day the order was paid, however late they register.

**If, and else.**

| What is different                                                                                                                                                                                           | The answer                                                                         | What the person sees          | What they can do next                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| no such number; no such order; not paid; cancelled; that piece not on that order; an e-mail that is not the order's, unless signed in as the account that placed it; registered already with another e-mail | `422` `serial`, `inventory.warranty_not_verified`, one for all                     | "we could not match these"    | check all three; then write to the shop, which can read a registration (J1) but not make or change one: **dead end** |
| the same again with the same e-mail, a second click                                                                                                                                                         | `201`, the same dates                                                              | success                       |                                                                                                                      |
| two presses at the very same moment, the first time                                                                                                                                                         | `201` both, the same dates (F-471); a loser with another e-mail is the `422` above | success                       |                                                                                                                      |
| over 20 tries in an hour on numbers that begin with the same four characters, by anybody                                                                                                                    | `422` `serial`, `inventory.warranty_too_many_attempts`                             | "try later"                   | wait an hour; a stranger's tries count against the honest buyer                                                      |
| the counter's store is down                                                                                                                                                                                 | the same `422`                                                                     |                               | later                                                                                                                |
| over 10 in ten minutes from one address                                                                                                                                                                     | `429`                                                                              |                               |                                                                                                                      |
| a malformed e-mail, something missing                                                                                                                                                                       | `400`                                                                              | the field                     |                                                                                                                      |
| the session ran out                                                                                                                                                                                         | registered as a guest                                                              |                               |                                                                                                                      |
| a sale made before the order line named its piece (F-214): the line names none, and nothing filled the old lines in                                                                                         | `422` `serial`, `inventory.warranty_not_verified`                                  | the refusal of a wrong number | write to the shop: **dead end** for those buyers                                                                     |
| part-refunded or returned                                                                                                                                                                                   | `201`: the order still has its payment date, _unverified_ by a run                 |                               |                                                                                                                      |

**What else changes.** A row with the e-mail, the account if there is one, and the order. No audit, no mail, no event.
It is in the person's privacy export.

**Order and time.** `warranty_months` is read at the registration and kept: a change later does not touch it.

**Can it be taken back.** Not by anybody: there is no edit, transfer or removal; the operator can only read it (J1).

## Seen as a product

1. **Fixed (F-214):** a sale writes the piece it sold onto the first line of that unit on the order that names none
   (`sellPieceToOrder`, `src/repositories/cart/reservation.repository.ts`), so `registerWarranty` in
   `src/services/inventory/warranty.service.ts` finds its line. Lines of sales made before this name no piece.
2. **Fixed (F-072):** `registerWarranty` in `src/services/inventory/warranty.service.ts` compares the order's e-mail with the one given and refuses a mismatch, unless the signed-in account is the one that placed the order.
3. **Fixed (F-471):** a create that loses at the unique piece reads the winner back: the same e-mail is answered with
   its cover, any other is the one refusal (`registerWarranty`, `src/services/inventory/warranty.service.ts`).
4. **Fixed (F-215):** `warrantyForSerial` in `src/services/inventory/warranty.service.ts` is served by the route `GET /admin/inventory/items/:serial/warranty` (`src/routes/admin/inventory.routes.ts`), so the shop can read a registration.
5. **Fixed (F-073):** `lookupSerialForAdmin` answers the acting organisation's own piece when several reachable ones
   share a number, else `409` `inventory.serial_in_several_organizations`, and leaves `acquisitionCostMinor` out unless
   the caller holds `inventory_cost.view` (`src/services/inventory/verification.ts`,
   `src/routes/admin/inventory.routes.ts`). The cost still carries no currency.
6. **Fixed (F-632):** the scenario document of the
   [operator's lookup](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_items_serial.md) now says it
   narrows to the acting organisation (its S7), and that of the public check says it reads the storefront's
   organisation, root when none is named.
7. **Fixed (F-217):** `inventory_serial_verification_enabled` (off) and `inventory_serial_verification_fields` (empty) are declared in [src/services/settings/read-setting-specs.ts], group `commerce`, so the settings screen offers them.
8. **Fixed (F-633):** the scenario document
   [GET_inventory_verify_serial](../../endpoints/scenarios/inventory/GET_inventory_verify_serial.md) now says a serial
   whose product is gone answers `200` without the title, as the code does.
9. **Fixed (F-093):** a sale leaves a consumed hold naming the order and the piece, and a cancelled sale gives back that
   piece (`sellPieceToOrder`, `returnOrderPiece`, `src/repositories/cart/reservation.repository.ts`). Only a sale made
   before sales were recorded against the order still brings back the piece of the unit that changed last.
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
