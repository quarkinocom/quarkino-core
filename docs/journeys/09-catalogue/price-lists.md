# Price lists

A set of prices for some people, in one currency, for a while or for good: wholesale in euro, staff at Christmas, a
trade fair's two days. The list says who and when; the prices in it are typed on each product.

## Who, and what must be true first

- **Making, changing or removing a list is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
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
  A --> B["Each list in turn: highest priority, then newest, then id"]
  B --> C{"Has it a price for this product or size?"}
  C -->|"yes"| P["That price, source price_list"]
  C -->|"no, and a list is left"| B
  C -->|"no list prices it"| O["The product's own price"]
  P --> K["Campaigns"]
  O --> K
```

## Journeys

### J1. Give the trade its own prices

**Where they are.** Commerce → Customer groups → Price lists.

1. `GET /admin/commerce/price-lists` → by priority, then newest; narrowed by `groupId` and `currencyCode`, searched by
   key and name.
2. New → `POST /admin/commerce/price-lists` `{key: "wholesale-eur", name, currencyCode: "EUR", groupId, priority: 10,
validFrom, validTo}` → `201`, active unless said otherwise. Empty, it changes no price yet: a product it does not
   price is priced by the next list beneath it, then by the product's own price.
3. On each product, the prices tab: 40.00 in this list → [`PUT /admin/entries/{id}/prices`](../06-editorial/entry-prices.md).
4. `PATCH /admin/commerce/price-lists/{id}` `{isActive: true}` → `200`. One list alone, as the list shows it →
   `GET /admin/commerce/price-lists/{id}` → `{ priceList }`, or `404` `price_list.not_found` (experimental).
5. Check: sign in as somebody of the group and open the product. There is no "price as" in the panel.

**Result.** People of the group pay the list's price wherever a price is worked out: grid, page, cart, order.

**If, and else.**

| What is different                 | The answer                                                                                                                    | What the person sees                 | What they can do next                 |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------- |
| a key with spaces                 | `422` `key`, `customer_group.invalid_key`                                                                                     | a message about a group's key        |                                       |
| the key exists; a second click    | `409` `price_list.exists`                                                                                                     |                                      | reload                                |
| a currency unknown or off         | `422` `currencyCode`, `currency.not_found`                                                                                    |                                      |                                       |
| a group that is not there         | `404` `customer_group.not_found`                                                                                              | a `404` for a field                  |                                       |
| it ends at or before it begins    | `422` `validTo`, `price_list.window_inverted`                                                                                 |                                      |                                       |
| a date that is none               | `422` on it, `price_list.invalid_date`                                                                                        |                                      |                                       |
| no exchange rate for the currency | `201`; without a rate a price in the base currency is shown in the base currency                                              |                                      |                                       |
| two people, one key, at once      | one `201`, the other `500`                                                                                                    |                                      | reload                                |
| `groupId: null`                   | a list for everybody                                                                                                          | visitors' prices change              | say so on the form                    |
| a buyer asks in another currency  | this list's price, converted, when it is in the base currency and neither a list nor the product has a price in the asked one | "about" the list's price             | a list per currency, for exact prices |
| a product missing from the list   | the next list's price, else its ordinary price                                                                                | one other price among wholesale ones | the screen cannot show the gaps       |

**What else changes.** Audit `price_list.write`, target type `price_list`, with the key. `priceListId` on a price
names the list that won. Order lines that exist keep their price; carts are priced anew.

**Order and time.** `validFrom` is included and `validTo` is not: on the stroke of `validTo` the old price is back. No
job runs; every read asks the clock. A cached page may be a minute behind.

**Can it be taken back.** J2.

### J2. Change, end or remove a list

**Where they are.** The list's form.

1. Other dates, name, group, priority, on or off → `PATCH /admin/commerce/price-lists/{id}` → `200`. `null` clears a
   date or the group. The key and the currency are not among them.
2. To end it: `isActive: false`, or a `validTo`. To remove it → `DELETE /admin/commerce/price-lists/{id}`. An empty
   list → `204`. A list that holds prices → `409` `price_list.has_prices`, with the count in `params.prices`; the
   screen shows the count and asks, then sends `?force=true` → `204`, **and every price in it goes too**.

**Result.** The next price read is without it.

**If, and else.**

| What is different                                                                                           | The answer                                    | What the person sees     | What they can do next            |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------ | -------------------------------- |
| currency or key in the body, an empty body                                                                  | `400`                                         |                          | a new list                       |
| unknown; deleted by a colleague; a second click                                                             | `404` `price_list.not_found`                  | gone                     | reload                           |
| only `validTo`, at or before the stored `validFrom` (or only `validFrom`, at or after the stored `validTo`) | `422` `validTo`, `price_list.window_inverted` |                          | send both dates                  |
| a group that is not there                                                                                   | `404` `customer_group.not_found`              |                          | load the groups again            |
| deleting a list that holds prices, without `force`                                                          | `409` `price_list.has_prices`                 | how many prices would go | `?force=true`, or end it instead |
| `force` that is not a boolean                                                                               | `400`                                         |                          |                                  |
| deleting a list in force, with `force=true`                                                                 | `204`                                         | prices go up at once     |                                  |

**What else changes.** Audit `price_list.write`, target type `price_list`: an edit holds the key; a deletion holds
the key, `deleted: true` and the number of prices that went, not the prices themselves. Price history is
06-editorial's.

**Order and time.** Two editors: the last one wins field by field.

**Can it be taken back.** Not a deletion: the prices are typed again, or imported (15-data-support). So end it instead.

## Seen as a product

1. **Fixed (F-469):** an edit with a group that is not there is `404` `customer_group.not_found`, and a new
   `validFrom` or `validTo` is checked against the stored other end (`updatePriceListForAdmin` and `readWindow` in
   `src/services/commerce/customer-group-admin.service.ts`).
2. **Fixed (F-150):** `deletePriceListForAdmin` in `src/services/commerce/customer-group-admin.service.ts` counts the
   list's prices and refuses with `409` `price_list.has_prices` unless `force=true` is given. The cascade itself stays,
   on purpose: it is said before it is done (`docs/api-versioning.md`, "a price list's delete warned").
3. **Fixed (F-631):** a list's audit rows have target type `price_list`, and a deletion's row holds the list's `key`
   (`src/routes/admin/customer-groups.routes.ts`).
4. **Fixed (F-470):** every list a person has (their group's and the ones for everybody, in the asked currency) is
   asked in priority order, and the first that prices the item wins; a short list no longer hides the prices of the
   one beneath it (`findApplicablePriceLists` in `src/repositories/commerce/customer-group.repository.ts`,
   `resolveBeforeCampaigns` in `src/services/catalog/price-resolver.ts`).
5. **Fixed (F-148, #256):** a buyer whose list is in the base currency and who switches currency sees that list's price
   converted, not the retail price (`buildPriceContext` in `src/services/catalog/price.service.ts`). A campaign on the
   list applies to it as in the base currency.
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
