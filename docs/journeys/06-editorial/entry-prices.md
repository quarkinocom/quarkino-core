# Prices of an entry

A product has one base price, a field of its data in the shop's own currency. Beside it an operator
may author exact prices: in another currency, for a customer group's price list, for one unit
(a size, a box of twelve), or for a period. An authored price is shown as typed, never converted.

## Who, and what must be true first

- **Operator** with `content_types.view` to see, `content_types.edit` to set, `content_types.destroy`
  to remove. Which entries they reach is computed from their content grants, so a role needs both
  families [src/routes/admin/entry-prices.routes.ts].
- **The currency** exists (`09-catalogue`). **A price list**, if named, is in that currency. **A
  unit**, if named, belongs to this product (any of its sisters), is live and not the implicit one.

## The map

```mermaid
flowchart TD
  ask["A buyer asks for a price"] --> unit{"Authored for their unit?"}
  unit -->|"no"| list{"Authored in their price list?"}
  list -->|"no"| cur{"Authored in their currency, in its period?"}
  cur -->|"no"| base["Base price, converted if the currency differs"]
  unit -->|"yes"| show["Shown as authored"]
  list -->|"yes"| show
  cur -->|"yes"| show
```

The exact order between unit and list is the resolver's and is told in `09-catalogue`; here it is
_unverified_.

## Journeys

### J1. See every price this product has

**Where they are.** The product's editor, tab "Prices".

1. Open → `GET /admin/entries/{id}/prices` → the rows (currency, list, unit, amount, compare-at,
   period, `onSale`), paged and sortable, and `base` on every page.
2. The screen shows the base first as "everything else", then the rows grouped by currency. Amounts
   are integers of the smallest unit; the screen divides by the currency's own number of decimals,
   which is 0 for some currencies and 3 for others.

**Result.** The operator knows what is authored and what is derived.

**If, and else.** No rows → the base alone, with "add a price in another currency". No base and no
rows → "this product has no price". Out of reach, or in the trash → 404 `entry.not_found`. Lacking
`content_types.view` → 403: a writer who may edit the product may not see its prices.

**What else changes.** Nothing. **Order and time.** A row whose period has passed stays in the list;
nothing marks it, the screen compares with the clock. **Can it be taken back.** Not a write.

### J2. Set an exact price

**Where they are.** The same tab, a small form.

1. Choose the currency, type amount and optionally "was", choose list, unit, from, until → save →
   `PUT /admin/entries/{id}/prices` → 200 `{price}`.

**Result.** One row per entry, currency, list and unit: saving again replaces it. Anything left out is
cleared, not kept: a save that sends no `validTo` removes the old one.

**If, and else.**

| What is different                            | The answer                                                                  | What the person sees                                        | What they can do                                          |
| -------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| Currency unknown                             | 422 `currency.not_found`                                                    | Error at the currency                                       | Choose another                                            |
| Price list unknown                           | 404 `price_list.not_found`                                                  | "That list is gone"                                         | Reload the lists                                          |
| List in another currency                     | 422 at `priceListId`                                                        | Error at the list                                           | Change one of the two                                     |
| Not whole, negative, too large               | 400 for a fraction; 422 `price.negative` or too large                       | Error at the amount                                         | Correct                                                   |
| "Was" below the price                        | 422 `price.compare_at_below_price`                                          | Error at "was"                                              | Correct                                                   |
| Unit of another product, retired, implicit   | 404 `inventory.unit_not_found`                                              |                                                             | Reload the units                                          |
| Dates unreadable, or the wrong way round     | 422 `price.invalid_date`, `price.window_inverted`                           | Error at the date                                           | Correct                                                   |
| A price for next month while one is in force | 200, and the present one is **replaced**                                    | The product falls back to the base today                    | **Trap.** One period per row: there is no queue of prices |
| Amount 0                                     | 200                                                                         | Free                                                        | The screen should ask                                     |
| Two operators at once                        | The later save wins; two first saves in the same instant meet a unique rule | The second sees an error (its exact status is _unverified_) | Save again                                                |
| Second click, retry                          | The same row again                                                          |                                                             | Safe                                                      |

**What else changes.** In the same transaction, a public price in force now (no list, no unit) is
written to the price history that feeds "lowest price lately" (`09-catalogue`). An audit row
`EntryPriceWrite` with currency and amount, but without list, unit, period or the amount before. No
version of the entry. The composed page is not refreshed.

**Order and time.** The period is checked when a price is asked for, by the server's clock; nothing
runs at its start, so nothing announces it. Carts and orders already made keep their own rules
(`12-buying`).

**Can it be taken back.** Type the old amount; only the audit and the price history remember it.

### J3. Remove an authored price

1. Cross on a row, confirm "the base price takes over" → `DELETE /admin/entries/{id}/prices/{priceId}`
   → 204.

**Where they are.** The same tab. **Result.** The next price found is used: list, currency, or base,
converted.

**If, and else.** Not this entry's, or already removed → 404 `price.not_found`; a second click lands
here and the screen may treat it as done. Lacking `content_types.destroy` → 403. The last price of a
product with no base → 204, and the product has no price: the screen should say so before.

**What else changes.** Audit `EntryPriceWrite {deleted: id}`, without saying what it was. Price
history is not told that the price ended. **Order and time.** As J2. **Can it be taken back.** No.

## Seen as a product

1. **Found:** src/services/catalog/entry-price-admin.service.ts writes and deletes without refreshing
   the composed page or the catalogue's facets, while the page carries the price: up to an hour old.
   Checked.
2. **Found:** src/routes/admin/entry-prices.routes.ts guards with `content_types.*` and its comment says
   "the same `content:manage` capability as the entry itself". A role made of single `content.*` grants
   can write a product and not price it. Checked.
3. **Found:** the audit of a price write keeps neither the old amount, nor list, unit and period
   (src/routes/admin/entry-prices.routes.ts). Nobody can answer "what did this cost on Tuesday for that
   group". Checked.
4. Missing: planned prices. The form has dates, which invites "from Monday", and saving it removes
   today's price.
5. Missing: prices are per entry, so each language's entry has its own rows; nothing copies a price
   to the sisters or warns that they differ. Checked: rows are keyed by entry id.
6. To decide: is a save that clears what it does not mention right for a form that may hide fields?

## Operations told here

| Operation                                     | Journey | Scenario document                                                                             |
| --------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `GET /admin/entries/{id}/prices`              | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_prices.md)            |
| `PUT /admin/entries/{id}/prices`              | J2      | [scenario](../../endpoints/scenarios/admin-content/PUT_admin_entries_id_prices.md)            |
| `DELETE /admin/entries/{id}/prices/{priceId}` | J3      | [scenario](../../endpoints/scenarios/admin-content/DELETE_admin_entries_id_prices_priceId.md) |
