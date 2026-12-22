# Price lists

A set of prices for some people, in one currency, for a while or for good: wholesale in euro, staff at Christmas, a
trade fair's two days. The list says who and when; the prices in it are typed on each product.

## Who, and what must be true first

- **Actors.** An operator with `customer_groups.list` to see and `customer_groups.edit` to change the lists; the prices
  inside need the permission of 06-editorial. Buyers, who never see a list, only its price.
- **Records.** An active currency ([currencies](currencies-and-rates.md)); a group if the list is not for everybody
  ([customer groups](customer-groups.md)).
- **Settings.** `pricing_enabled`; `campaigns_enabled`, since a campaign works on the list's price.
- **Scope.** Lists are the instance's, across organisations.
- **Screen.** `customer-groups` ([screens](../../admin-panel/screens.md)).

## The map

```mermaid
flowchart TD
  Q["A person asks for a price, in a currency, now"] --> A["Active lists in that currency, inside their dates, for everybody or for this group"]
  A --> B["One list: highest priority, then newest, then id"]
  B --> C{"Has it a price for this product or size?"}
  C -->|"yes"| P["That price, source price_list"]
  C -->|"no"| O["The product's own price; the next list is not asked"]
  P --> K["Campaigns"]
  O --> K
```

## Journeys

### J1. Give the trade its own prices

**Where they are.** Commerce → Customer groups → Price lists.

1. `GET /admin/commerce/price-lists` → by priority, then newest; narrowed by `groupId` and `currencyCode`, searched by
   key and name.
2. New → `POST /admin/commerce/price-lists` `{key: "wholesale-eur", name, currencyCode: "EUR", groupId, priority: 10,
validFrom, validTo}` → `201`, active unless said otherwise. Empty, it changes no price yet, **but it may already
   take the place of another list**: being first, it is the only one asked.
   So make it with `isActive: false`.
3. On each product, the prices tab: 40.00 in this list → [`PUT /admin/entries/{id}/prices`](../06-editorial/entry-prices.md).
4. `PATCH /admin/commerce/price-lists/{id}` `{isActive: true}` → `200`.
5. Check: sign in as somebody of the group and open the product. There is no "price as" in the panel.

**Result.** People of the group pay the list's price wherever a price is worked out: grid, page, cart, order.

**If, and else.**

| What is different                 | The answer                                    | What the person sees                  | What they can do next           |
| --------------------------------- | --------------------------------------------- | ------------------------------------- | ------------------------------- |
| a key with spaces                 | `422` `key`, `customer_group.invalid_key`     | a message about a group's key         |                                 |
| the key exists; a second click    | `409` `price_list.exists`                     |                                       | reload                          |
| a currency unknown or off         | `422` `currencyCode`, `currency.not_found`    |                                       |                                 |
| a group that is not there         | `404` `customer_group.not_found`              | a `404` for a field                   |                                 |
| it ends at or before it begins    | `422` `validTo`, `price_list.window_inverted` |                                       |                                 |
| a date that is none               | `422` on it, `price_list.invalid_date`        |                                       |                                 |
| no exchange rate for the currency | `201`: a list is never converted              |                                       |                                 |
| two people, one key, at once      | one `201`, the other `500`                    |                                       | reload                          |
| `groupId: null`                   | a list for everybody                          | visitors' prices change               | say so on the form              |
| a buyer asks in another currency  | this list is not looked at                    | another price                         | make a list per currency        |
| a product missing from the list   | its ordinary price                            | one retail price among wholesale ones | the screen cannot show the gaps |

**What else changes.** Audit `PriceListWrite`. Order lines that exist keep their price; carts are priced anew.

**Order and time.** `validFrom` is included and `validTo` is not: on the stroke of `validTo` the old price is back. No
job runs; every read asks the clock. A cached page may be a minute behind.

**Can it be taken back.** J2.

### J2. Change, end or remove a list

**Where they are.** The list's form.

1. Other dates, name, group, priority, on or off → `PATCH /admin/commerce/price-lists/{id}` → `200`. `null` clears a
   date or the group. The key and the currency are not among them.
2. To end it: `isActive: false`, or a `validTo`. To remove it → `DELETE /admin/commerce/price-lists/{id}` → `204`, **and
   every price in it goes too**. The screen must count them and ask; the API does neither.

**Result.** The next price read is without it.

**If, and else.**

| What is different                               | The answer                   | What the person sees          | What they can do next |
| ----------------------------------------------- | ---------------------------- | ----------------------------- | --------------------- |
| currency or key in the body, an empty body      | `400`                        |                               | a new list            |
| unknown; deleted by a colleague; a second click | `404` `price_list.not_found` | gone                          | reload                |
| only `validTo`, before the stored `validFrom`   | `200`                        | a list that is never in force | send both dates       |
| a group that is not there                       | `500`                        | an error without words        | load the groups again |
| deleting a list in force                        | `204`                        | prices go up at once          |                       |

**What else changes.** Audit: the key, or `deleted: true`; not what was there. It is filed under the target type of a
customer group. Price history is 06-editorial's.

**Order and time.** Two editors: the last one wins field by field.

**Can it be taken back.** Not a deletion: the prices are typed again, or imported (15-data-support). So end it instead.

## Seen as a product

1. **Found:** [src/services/commerce/customer-group-admin.service.ts:277-293] an edit checks neither that the group
   exists (the database's refusal becomes `500`) nor the new date against the stored one.
2. **Fixed (F-150):** `deletePriceListForAdmin` in `src/services/commerce/customer-group-admin.service.ts` counts the list's prices and refuses with `price_list.has_prices` unless `force` is given.
3. **Found:** [src/routes/admin/customer-groups.routes.ts:288] a list's audit rows have target type `CustomerGroup`, and
   a deletion's holds no key: a search by what was deleted finds nothing.
4. **Found:** [src/repositories/commerce/customer-group.repository.ts:186-200] with
   [src/services/catalog/price-resolver.ts:258-261]: only the first list is asked. A staff list of three products takes
   from its people every price of the list beneath it. It may be meant; nothing on the way says so.
5. **Fixed (F-148):** `resolveBeforeCampaigns` in `src/services/catalog/price-resolver.ts` tries the list's and the entry's price in the base currency before converting the base price, so a buyer who switches currency keeps the list.
6. Missing: the prices in a list, seen together; a copy of a list; "price as this customer"; a percentage off instead
   of typing each.
7. Works well: the group comes from the session and nothing else; dates need no job; the currency cannot drift.

## Operations told here

| Operation                                 | Journey | Scenario document                                                                            |
| ----------------------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `GET /admin/commerce/price-lists`         | J1      | [scenario](../../endpoints/scenarios/admin-commerce/GET_admin_commerce_price-lists.md)       |
| `GET /admin/commerce/price-lists/{id}`    | J1      | [scenario](../../endpoints/scenarios/admin-commerce/GET_admin_commerce_price-lists_id.md)    |
| `POST /admin/commerce/price-lists`        | J1      | [scenario](../../endpoints/scenarios/admin-commerce/POST_admin_commerce_price-lists.md)      |
| `PATCH /admin/commerce/price-lists/{id}`  | J2      | [scenario](../../endpoints/scenarios/admin-commerce/PATCH_admin_commerce_price-lists_id.md)  |
| `DELETE /admin/commerce/price-lists/{id}` | J2      | [scenario](../../endpoints/scenarios/admin-commerce/DELETE_admin_commerce_price-lists_id.md) |
