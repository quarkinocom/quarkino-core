# Variants and units

A product is one thing to buy, or several: a size, a colour, a size in a colour. Each thing that can be bought is a
unit, with its own code, stock, dimensions and sale dates. This is where an operator says which units a product has,
how they differ, what each looks like, and which is no longer made.

## Who, and what must be true first

- **Actors.** An operator with `inventory.view` to look and `inventory.config` to change. The system, which gives a
  product its first unit when somebody first needs it.
- **Records.** A `product` entry of the operator's organisation, in any state but deleted; any of its translations
  answers for all of them, because units belong to the translation group. For variants, the product type must offer
  at least one option: an active `select` field with `variantOption: true` (05-content-model). A default stock
  location and the reason `opening_balance`, both seeded.
- **Settings.** `reports_timezone` decides which day it is for a sale window. No feature switch.
- **Screen.** `inventory` under Commerce, opened from a product or from the stock list
  ([screens](../../admin-panel/screens.md)).

## The map

```mermaid
flowchart TD
  P["Product, never used"] -->|"first read of its units, first cart, or first waitlist join"| O["Its own unit: in stock 1, or sold 0"]
  O -->|"first variant is created"| V1["The same unit, now the first variant: id, stock, holds and orders kept"]
  V1 -->|"second variant"| V2["New unit: sold, stock 0"]
  V2 -->|"stock is recorded"| V3["On sale"]
  V1 --> R["Retired"]
  V3 --> R
  R -->|"code and combination are free again"| V2
  R -->|"the last one"| X["The product is sold; nothing sells it until a variant is made"]
  O -. "no way to retire the own unit: 409" .-> O
```

**What else it tells.** When what a published product's unit offers changes (in stock, reserved, sold, or no longer
on sale), `commerce.unit.availabilityChanged` is stated within a minute, whatever wrote the unit: a movement, a
threshold, a hold, a sale, a variant made or retired, a file. It names the product's page and the units, and never a
quantity; a piece held and released within the minute says nothing (#295,
[webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. See what a product is sold as

**Where they are.** The product's page in the panel, tab Stock.

1. `GET /admin/inventory/products/{entryId}/units` → every unit in display order, retired ones among them with
   `retiredAt`. A plain product has one row, `isImplicit: true`: its own unit.
2. The screen draws one line for a plain product, or a grid of variants with the retired ones folded away. It shows
   code, option values, quantity, availability, thresholds, dates and dimensions.

**Result.** The operator knows what can be bought. If the product had no unit at all, it has one now: this read
**writes**. The unit takes the product's `reference` as its code unless another live unit of the organisation has it
(then none), its availability from the product's field, and, unless it is `sold`, an opening movement of one
[src/repositories/catalog/product-unit.repository.ts:76-150].

**If, and else.**

| What is different                                       | The answer                             | What the person sees                                | What they can do next                                 |
| ------------------------------------------------------- | -------------------------------------- | --------------------------------------------------- | ----------------------------------------------------- |
| not a product, deleted, another organisation's, unknown | `404` `inventory.unit_not_found`       | not found                                           | back                                                  |
| no default stock location on the instance               | `409` `inventory.no_default_location`  | the tab will not open for a product nobody has used | set one; there is no screen for it here: **dead end** |
| the reason `opening_balance` was lost                   | `422` `inventory.reason_not_declared`  | the same                                            | restore the seed: **dead end** in the panel           |
| two people open an unused product at once               | `200` both, with the same unit (F-478) | the same tab                                        |                                                       |
| all variants retired                                    | `200` with only retired rows           | "no longer sold"                                    | J2: make one                                          |
| may change but not look (`inventory_config:manage`)     | `403`                                  | no tab                                              | ask for `inventory.view`                              |

**What else changes.** On the first read: a stock movement, so the stock reports are refreshed.

**Order and time.** Reading twice is the same as once.

**Can it be taken back.** The unit that a read made cannot be removed.

### J2. Give a product its sizes

**Where they are.** The same tab, "Sell in variants".

1. The screen offers the type's options and their values. The operator ticks Size, and makes S →
   `POST /admin/inventory/products/{entryId}/units` with `optionValues: {size: "s"}`, and a `code` if they have one.
   `201`: **the product's own unit is now S.** Its id, its stock, its holds, its order lines, its waitlist are S's.
   The screen must say so before it happens: "the 4 you have become size S".
2. M and L the same way → `201` each, `availability: sold`, quantity 0, placed last.
3. Stock is recorded for each ([stock movements](stock-movements.md)), which puts it on sale.
4. Prices that differ by size are typed on the product's page, for the unit ([06-editorial](../06-editorial/entry-prices.md)).

**Result.** The product page has `options` and `variants`; the bare product can no longer be held or bought, only a
variant of it.

**If, and else.**

| What is different                                                    | The answer                                                                                         | What the person sees                   | What they can do next                               |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------- |
| the type offers no options, or the key is not one                    | `422` on that key, `inventory.option_not_declared`                                                 | the field marked                       | add the option to the type (05-content-model)       |
| no option given                                                      | `422` `inventory.variant_needs_option`                                                             |                                        | choose one                                          |
| four options on the first variant                                    | `422` `inventory.variant_too_many_axes`                                                            | at most three                          | leave one out                                       |
| an option the product does not use (the first variant fixed the set) | `422` on it, `inventory.variant_axis_fixed`                                                        | "this product does not vary by colour" | retire all and start again, or make another product |
| one of the set missing, or a value outside the list                  | `422` on the field, the field engine's message                                                     | the field marked                       | correct it                                          |
| the combination is on sale already                                   | `409` `inventory.variant_exists`                                                                   | "there is an M"                        | edit that one                                       |
| the code is another live unit's in this organisation                 | `409` `inventory.code_taken`; nothing is promoted                                                  | "code in use", without saying by what  | search the stock list for it                        |
| the hundred-and-first on sale                                        | `422` `inventory.variant_limit`                                                                    |                                        | retire one                                          |
| two creations at the ninety-ninth, at once                           | one created, the other `422` `inventory.variant_limit`: creations of one product run one at a time |                                        | retire one                                          |
| an empty code                                                        | accepted: no code                                                                                  |                                        |                                                     |
| `optionValues` left out, over sixteen keys, a key nobody declared    | `400` `REQUEST_VALIDATION`                                                                         | a screen bug                           |                                                     |
| lost answer, then pressed again                                      | the second is `409` `inventory.variant_exists`                                                     | looks like a failure, and is a success | reload the list                                     |

**What else changes.** Audit `ProductUnitCreate` with the values, the code and `promoted`. The product's own
availability is the best of its units from now on, and editing its `availability` field no longer sticks.

**Order and time.** Two operators who make the first variant at the same moment: one promotes the own unit, the other
makes a second variant, checked again against the options the first fixed: if they chose different options (one Size,
one Colour), the second is refused `422` as in the table, `inventory.variant_axis_fixed` on the option the first did
not use (F-479). The limit of one hundred is counted before the write, and two may pass it together. A cart that held
the plain product keeps its line: the unit is the same.

**Can it be taken back.** A product sold by variant never becomes a plain one again. A variant made by mistake is
retired (J4), and before it is sold, its combination can be changed (J3).

### J3. Correct a unit: its code, dates, size of the box, or which size it is

**Where they are.** A unit's row, opened for editing.

1. They change the code, the position in the list, whether its quantity is counted (`tracksQuantity`), the box's
   weight and measures, or the days it is sold → `PATCH /admin/inventory/units/{id}` with only what changed → `200`
   with the unit.
2. A sale window is two calendar days, `saleFrom` and `saleTo`, both included, in the shop's reporting time zone.
   `null` clears a side. Outside it the product stays published and buying is refused.
3. They made an L that should be an XL → the same call with the whole `optionValues`.

**Result.** The unit says what it should, and the audit holds both sides of what changed.

**If, and else.**

| What is different                                    | The answer                                               | What the person sees        | What they can do next                                            |
| ---------------------------------------------------- | -------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------- |
| nothing in the body, an unknown key                  | `400`                                                    |                             |                                                                  |
| a day that is not one (`2026-02-30`)                 | `422` `saleFrom` or `saleTo`, `field.invalid`            | the field marked            |                                                                  |
| it ends before it begins, against what is stored too | `422` `saleTo`, `inventory.sale_window_inverted`         |                             |                                                                  |
| the unit is retired                                  | `409` `inventory.unit_retired`                           | read only                   | make another                                                     |
| option values on the product's own unit              | `422` `optionValues`, `inventory.unit_not_a_variant`     |                             | J2                                                               |
| option values once any cart or order line names it   | `409` `inventory.variant_in_use`                         | "somebody bought this size" | retire it and make another; a cart left behind for months counts |
| the new combination or code is taken                 | `409` `inventory.variant_exists`, `inventory.code_taken` |                             |                                                                  |
| an option the other variants do not use              | `422`, `inventory.variant_axis_fixed`                    |                             |                                                                  |
| unknown, or another organisation's                   | `404` `inventory.unit_not_found`                         |                             |                                                                  |

**What else changes.** Audit `ProductUnitWrite` with before and after of what changed only. The public page within a
minute.

**Order and time.** Two people editing one unit: the last one to save wins field by field, and neither is told. The
question "is it in a cart or an order?" is asked inside the write's transaction, which locks the unit's row first: a
cart line, an order line (_unverified_ by a run: by the foreign key's lock on the row) or a retire in that instant
waits for the edit, and an edit after a retire is `409`
`inventory.unit_retired` (F-480). `tracksQuantity` is off on a new unit; until it is on, the unit is not
in a stocktake and is never "out" in the stock list.

**Can it be taken back.** Write the old values again; the audit has them.

### J4. Stop making a size

**Where they are.** The variant's row, "Retire".

1. A dialog asks why; the reason is required → `POST /admin/inventory/units/{id}/retire` `{reason}` → `200`, the unit
   with `retiredAt`.
2. The row moves to the folded list. The public page leaves it out; the product's availability is worked out again
   from the rest.

**Result.** It cannot be held or sold again. The orders, holds and movements that name it still do, and stock that was
held can still come back to it.

**If, and else.**

| What is different                  | The answer                           | What the person sees                                                               | What they can do next                                             |
| ---------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| no reason, or over 500 characters  | `400`                                |                                                                                    |                                                                   |
| already retired, or a second click | `409` `inventory.unit_retired`       | "already retired"                                                                  | reload                                                            |
| the product's own unit             | `409` `inventory.unit_not_a_variant` |                                                                                    | unpublish the product instead                                     |
| the last live one                  | `200`; the product reads `sold`      | the shop shows it sold out                                                         | make a variant, with any options this time                        |
| it still has stock                 | `200`, nothing is said               | stock on a shelf nobody sells from                                                 | write it off by hand first or after: movements are still accepted |
| it is in carts                     | `200`                                | the buyer's cart refuses at checkout                                               |                                                                   |
| people are waiting for it          | `200`                                | nothing: the sweep skips a retired unit, see [waitlist](back-in-stock-waitlist.md) | they wait without an end; nobody is told                          |

**What else changes.** Audit `ProductUnitRetire` with the reason, code and option values. Its code and its combination
are free. Its own prices stay on the row, unseen.

**Order and time.** Two retires: one wins, the other is `409`. A retire between somebody's add and their checkout wins.

**Can it be taken back.** No. A new variant with the same combination and code is a new unit, with no stock and no
history.

### J5. Show the right picture for each colour

**Where they are.** The product's Pictures tab, "By option".

1. `GET /admin/inventory/products/{entryId}/option-images` → the pictures of each option and value, in order.
2. They choose Colour: Black, pick four from the library (07-site) and arrange them →
   `PUT /admin/inventory/products/{entryId}/option-images` `{option: "colour", value: "black", assetIds: […]}`. The
   list replaces that value's whole list. → `200`.

**Result.** On the product page the value carries its `images`; choosing Black swaps the gallery. Search-engine data
for the Black variants names them.

**If, and else.**

| What is different                                               | The answer                                  | What the person sees                  | What they can do next |
| --------------------------------------------------------------- | ------------------------------------------- | ------------------------------------- | --------------------- |
| not an option of the type                                       | `422` `inventory.option_not_declared`       |                                       |                       |
| a value outside the list                                        | `422`, the field engine's message           |                                       |                       |
| a private asset, a video, another organisation's, a deleted one | `422` `inventory.option_image_invalid`      | which one is not said                 | pick again            |
| over twenty, or one twice                                       | `400`                                       |                                       |                       |
| an empty list                                                   | `200`: the value has no pictures of its own | the product's gallery shows           |                       |
| no variant has that value yet                                   | `200`                                       | nothing public changes until one does |                       |
| unknown product                                                 | `404` `inventory.unit_not_found`            |                                       |                       |

**What else changes.** Audit `ProductOptionMediaWrite` with both lists. The library then refuses to delete those
assets as in use.

**Order and time.** The last save wins whole: two people arranging one colour, one arrangement is lost.

**Can it be taken back.** Put the old list again, from the audit.

## Seen as a product

1. **Fixed (F-478):** the mint of a product's own unit runs its create under a savepoint, and the loser of two rolls
   back to it before reading the winner's row (`ensureImplicitUnit`,
   `src/repositories/catalog/product-unit.repository.ts`).
2. **Fixed (F-479):** the loser of two first variants reads the winner's options again and is held to them before it
   is created (`createVariantWithin`, `src/services/inventory/variant-admin.service.ts`).
3. **Fixed (F-480):** `updateUnit` locks the unit's row, then checks carts, orders and the retire, then writes, in one
   transaction (`src/services/inventory/variant-admin.service.ts`).
4. **Fixed (F-634):** the scenario documents of the variant routes
   ([create](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_products_entryId_units.md),
   [edit](../../endpoints/scenarios/admin-inventory/PATCH_admin_inventory_units_id.md)) now say `inventory.config` is
   reachable from `settings:manage` and from `inventory_config:manage`, as
   src/services/authz/legacy-aliases.ts:436 grants.
5. A `GET` that writes (J1) is worth a line on the screen: opening the tab puts one piece in stock for a product whose
   field says in stock.
6. Retiring says nothing of the stock, carts, waiters and prices it leaves. The dialog should count them; no call gives
   the counts.
7. An abandoned cart locks a combination for as long as the cart lives. Decide whether only orders should.
8. A refused code does not say whose it is, nor a refused picture which.
9. Missing: reorder in one call (each row is a `PATCH` of `position`), make many variants at once (the units import
   does), copy sizes from another product, un-retire.
10. Works well: the first variant keeps the stock and the history; the database, not a question asked before, decides
    who has a code.

## Operations told here

| Operation                                               | Journey | Scenario document                                                                                           |
| ------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /admin/inventory/products/{entryId}/units`         | J1      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_products_entryId_units.md)         |
| `POST /admin/inventory/products/{entryId}/units`        | J2      | [scenario](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_products_entryId_units.md)        |
| `PATCH /admin/inventory/units/{id}`                     | J3      | [scenario](../../endpoints/scenarios/admin-inventory/PATCH_admin_inventory_units_id.md)                     |
| `POST /admin/inventory/units/{id}/retire`               | J4      | [scenario](../../endpoints/scenarios/admin-inventory/POST_admin_inventory_units_id_retire.md)               |
| `GET /admin/inventory/products/{entryId}/option-images` | J5      | [scenario](../../endpoints/scenarios/admin-inventory/GET_admin_inventory_products_entryId_option_images.md) |
| `PUT /admin/inventory/products/{entryId}/option-images` | J5      | [scenario](../../endpoints/scenarios/admin-inventory/PUT_admin_inventory_products_entryId_option_images.md) |
