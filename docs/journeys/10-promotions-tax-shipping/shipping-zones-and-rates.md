# Shipping zones and rates

A zone is a set of places. A rate is the fee for bringing something to a zone by one method. Together they answer "do you deliver to me, and for how much", as long as the method has no pricing rules of its own.

## Who, and what must be true first

- **Making, changing or removing a zone or a rate is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Delivery manager** with `shipping.list` to look, `.create`, `.edit`, `.destroy` to change. Zones and rates belong to the whole instance.
- The `shipping` feature. The sale rules `shipping_active` and `shipping_allowed_methods` of the product type ([sale rules](../05-content-model/sale-rules.md)).
- For a rate: a method ([methods](shipping-methods-and-offers.md)), a zone, and a currency that can be turned into the shop's default one ([currencies](../09-catalogue/currencies-and-rates.md)).
- For a zone by division: the tree of [places](../04-instance/places.md). For a zone by union: countries marked as members there.
- **Screen.** `shipping` ([screens](../../admin-panel/screens.md)).

## The map

```mermaid
flowchart TD
  D["A destination: country, region, postcode, division"] --> E{"Zones that match"}
  E -->|"none"| N["No zone: only pickup methods"]
  E -->|"some"| B["Ranked best first: postcode, then division (deeper first), then region, then country, then union; then sortOrder"]
  B --> M{"For each method"}
  M -->|"has rate rules"| R["Rules price it; the rate is not read"]
  M -->|"no rate rules, a rate in some matching zone"| F["The flat fee of the best zone that has one"]
  M -->|"no rate rules, no rate in any matching zone"| U["Not offered: never free"]
  F --> C{"Rate's currency"}
  C -->|"same, or convertible"| O["Offered"]
  C -->|"no rate to convert"| U
```

## Journeys

### J1. Open delivery to a new part of the world

**Where they are.** Commerce → Shipping, the Zones tab: `GET /admin/shipping/zones`, by `sortOrder` then name; `q` searches the key and the name. Each row has its `key`, its five kinds of place and `matchable`. The zones the shop recipe installs are `european_union` and `home_country`, so the panel can name them in the reader's language. A screen opened by link reads one zone with `GET /admin/shipping/zones/{id}`, and one fee with `GET /admin/shipping/rates/{id}`.

1. New zone "Islands" → `POST /admin/shipping/zones` `{name, countryCodes: ["XX"], postcodePatterns: ["07*", "08*"], sortOrder: 10}` → `201` with `matchable: true` and its `key`: one may be sent (`409` `shipping.zone_key_exists` when taken), else it is written from the name. It is fixed afterwards.
   - `countryCodes` fence the zone: when there are any, nothing outside them matches, whatever else is listed [src/services/shipping/zone-match.ts].
   - A pattern is a glob: `*` any run, `?` one character.
   - `divisionIds` up to 200; an address inside a listed place matches, however deep.
   - `matchesUnion: true` alone is a good zone: all member countries.
2. Rates tab: `GET /admin/shipping/rates` → every rate of every method and zone, by id or by `amount`, with `currencyQuotable`. `methodId` and `zoneId` narrow it to one row or one column of the grid "methods across, zones down".
3. Click the cell → `POST /admin/shipping/rates` `{methodId, zoneId, amountMinor: 1290}` → `201`. Without `currencyCode` the shop's default is taken; with none set, the euro [src/services/shipping/shipping-admin.service.ts, src/repositories/shipping/shipping.repository.ts:263].
4. Check as a buyer: [`GET /shipping/offers`](shipping-methods-and-offers.md) with that country and postcode. A shared answer may be five minutes old.

**Result.** The next basket going there is priced with it.

**If, and else.**

| What is different                                       | The answer                                                                                                                                                                              | What the person sees                                                                     | What they can do next                                     |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| no place at all in the zone                             | `422` `validation.failed`; all five fields carry `shipping.zone_matches_nothing`                                                                                                        | five red fields for one mistake                                                          | fill any one                                              |
| a country of one or three letters; a pattern over 20    | `400`                                                                                                                                                                                   | error at the field                                                                       | correct                                                   |
| a country, region or division that is in no list        | `201`; nothing checks                                                                                                                                                                   | a zone that matches nobody, `matchable: true` all the same                               | pick from the lists of [places](../04-instance/places.md) |
| lower-case countries                                    | `201`; compared without regard to case                                                                                                                                                  | works                                                                                    |                                                           |
| two zones overlap                                       | `201`; a method is priced by the best zone that has a rate for it, then the next                                                                                                        | a buyer in the narrow zone pays its rate where it has one, and the wide zone's elsewhere | put on the narrow zone only the rates that differ         |
| two zones of the same kind match                        | the smaller `sortOrder`                                                                                                                                                                 |                                                                                          | give them an order                                        |
| a rate for the pair exists; a second click              | `409` `shipping.rate_exists`                                                                                                                                                            |                                                                                          | change the one that is there                              |
| method or zone gone                                     | `404` `shipping.method_not_found` / `shipping.zone_not_found`                                                                                                                           |                                                                                          | reload                                                    |
| a currency nobody keeps, or off                         | `422` `currencyCode`: `shipping.rate_currency_unknown`                                                                                                                                  |                                                                                          | pick an active one                                        |
| an active currency with no exchange rate to the default | `422` `currencyCode`: `shipping.rate_currency_unconvertible`                                                                                                                            |                                                                                          | record the exchange rate first                            |
| the shop has no default currency yet                    | `201` with any three letters                                                                                                                                                            | nothing warns                                                                            | set a default first                                       |
| a negative or huge amount                               | below nought `400`; more than a money column holds (2147483647, the `maximum` the document states) `422` `money.amount_too_large` on `amountMinor` [src/lib/money/amount-ceiling.ts:30] |                                                                                          |                                                           |
| `amountMinor: 0`                                        | `201`                                                                                                                                                                                   | free delivery there                                                                      | say "free" on the form                                    |
| a currency without decimals, or with three              | whole minor units; the form must know the currency's decimals                                                                                                                           | a fee a hundred times off is accepted                                                    | show the formatted sum beside the field                   |
| lost answer                                             | the zone may exist: names need not be unique, so a second press makes **two**                                                                                                           | twins                                                                                    | delete one; for a rate the second press is `409`          |
| session gone                                            | `401`                                                                                                                                                                                   | form kept, sign in                                                                       | send again                                                |
| nothing yet                                             | `200`, empty                                                                                                                                                                            | "No zones: only pickup is offered"                                                       | J1                                                        |

**What else changes.** Audit `shipping.create` with `resource: zone` or `rate`, and no values. Nothing is sent to anybody.

**Order and time.** Two people creating the same rate at once: the key of the table decides, one `409`. Zones have no unique name, so both are made.

**Can it be taken back.** J2, J3.

### J2. Move a border, or change a fee

**Where they are.** The row's form.

1. `PATCH /admin/shipping/zones/{id}` with what changed; arrays replace whole. `200` with the zone and `matchable`.
2. `PATCH /admin/shipping/rates/{id}` `{amountMinor, currencyCode?}` → `200` with `currencyQuotable` worked out again. The amount must be sent even when only the currency changes; method and zone cannot be changed.

**Result.** The next quote. A buyer who has seen the old fee and sent `expectedTotalMinor` is told `409` `checkout.price_changed` ([checkout](../12-buying/checkout.md)).

**If, and else.**

| What is different                                                | The answer                                                  | What the person sees     | What they can do next                 |
| ---------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------ | ------------------------------------- |
| the last place taken away (`countryCodes: []` on a country zone) | `422`, the five fields                                      | refused                  | put another place, or delete the zone |
| renaming a zone that already matches nothing                     | `200`, `matchable: false`                                   | a badge "serves nowhere" | give it a place                       |
| zone or rate deleted meanwhile                                   | `404` `shipping.zone_not_found` / `shipping.rate_not_found` |                          | reload                                |
| only the currency sent                                           | `400`, `amountMinor` missing                                |                          | send both                             |
| the currency's exchange rate was removed since the rate was made | `200`, `currencyQuotable: false`                            | a warning on the row     | record a rate, or re-price            |
| two people save                                                  | the last one wins                                           |                          |                                       |

**What else changes.** Audit `shipping.update`.

**Order and time.** A rate is read when an offer is made and again when the order is made; nothing holds it in between.

**Can it be taken back.** Type the old value. No history is kept: the audit row has no values, so the old figure is nowhere.

### J3. Stop delivering somewhere

1. `DELETE /admin/shipping/rates/{id}` → `204`: this method, there, no more.
2. `DELETE /admin/shipping/zones/{id}` → `204`: **with all rates on it**. The answer names nothing, so the screen asks first with the number `GET /admin/shipping/zones/{id}` gives in `uses.rates`.

**Result.** Destinations of that zone fall to the next zone that matches them, with other fees, or to none: closing a narrow zone can _open_ a wide one's prices.

**If, and else.**

| What is different                              | The answer                                                                                                      | What the person sees   | What they can do next     |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------- |
| already gone; second click; two people at once | `404`                                                                                                           |                        | reload                    |
| a draft at the desk had a method priced by it  | the draft keeps its figure until its next change, which is then refused: `checkout.shipping_option_unavailable` | the desk sees it late  | choose another method     |
| a buyer on the checkout page                   | `400` `checkout.shipping_option_unavailable`                                                                    | "not for this address" | another method or address |

**What else changes.** Audit `shipping.delete`. Orders keep their fee.

**Can it be taken back.** No. Make the zone and every rate again.

### J4. Find out why an option vanished

**Where they are.** A customer says: "your courier is not offered any more".

1. Rates list: a row with `currencyQuotable: false`. Its currency lost its exchange rate, so the option is not offered rather than offered at a wrong sum.
2. The same is mailed, when `commerce_shipping_rate_unquotable_alert` is on (it is off by default): the event `commerce.shipping_rate.unquotable`, by e-mail to operators, once per rate per day, from a sweep every six hours [src/services/commerce/ops-alerts.service.ts:208, src/config/constants.ts:301].
3. Zones list: `matchable: false`; or no zone the address falls in has a rate for the method.
4. Methods: switched off, a rule, `shipping_allowed_methods`.

**If, and else.** Nothing tells which zones an address falls in except the public offers' `zoneKey`, the id of the zone that priced that offer, and only when something is offered. An address with no offer at all gives no reason: a **dead end** for whoever looks for the cause, who must compare by eye.

## Seen as a product

1. **Fixed (F-498):** every zone the destination falls in is asked, best first, and a method is priced by the first that has a rate for it: a postcode zone made for one island surcharge no longer hides the methods only its country zone prices. An offer's `zoneKey` names the zone that priced it (`src/services/shipping/shipping.service.ts` `resolveShippingOffers`).
2. **Fixed (F-211):** `shipping_free_zone` is no longer on the panel. Where delivery is free is a rate of 0 in a zone (`src/services/shipping/shipping.panel.ts`).
3. **Fixed (#93):** one zone and one rate have a `GET`, and the list of rates takes `methodId` and `zoneId`.
4. No preview "which zone is this address in, and why not that one".
5. **Fixed (#93):** `GET /admin/shipping/zones/{id}` counts the rates a deletion takes. The `204` itself still says nothing.
6. The audit row holds the kind and the id, never the values: "who put the fee up, and from what" cannot be answered.
7. Five error fields for one missing choice need a screen that knows it is one mistake.
8. **Fixed (F-499):** the address set on a draft at the desk (`PUT /admin/orders/drafts/{id}/address`, and the correction of a placed order's address) takes an optional `divisionId`, stored with it, so a zone made of divisions matches there (`src/models/order/order.schemas.ts`).
9. Open: should a zone's codes be checked against the list of countries and regions?

## Operations told here

| Operation                           | Where  | Scenario                                                                               |
| ----------------------------------- | ------ | -------------------------------------------------------------------------------------- |
| `GET /admin/shipping/zones`         | J1     | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_zones.md)       |
| `POST /admin/shipping/zones`        | J1     | [scenario](../../endpoints/scenarios/admin-shipping/POST_admin_shipping_zones.md)      |
| `PATCH /admin/shipping/zones/{id}`  | J2     | [scenario](../../endpoints/scenarios/admin-shipping/PATCH_admin_shipping_zones_id.md)  |
| `DELETE /admin/shipping/zones/{id}` | J3     | [scenario](../../endpoints/scenarios/admin-shipping/DELETE_admin_shipping_zones_id.md) |
| `GET /admin/shipping/rates`         | J1     | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_rates.md)       |
| `POST /admin/shipping/rates`        | J1     | [scenario](../../endpoints/scenarios/admin-shipping/POST_admin_shipping_rates.md)      |
| `PATCH /admin/shipping/rates/{id}`  | J2     | [scenario](../../endpoints/scenarios/admin-shipping/PATCH_admin_shipping_rates_id.md)  |
| `DELETE /admin/shipping/rates/{id}` | J3     | [scenario](../../endpoints/scenarios/admin-shipping/DELETE_admin_shipping_rates_id.md) |
| `GET /admin/shipping/zones/{id}`    | J1, J3 | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_zones_id.md)    |
| `GET /admin/shipping/rates/{id}`    | J1     | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_rates_id.md)    |
