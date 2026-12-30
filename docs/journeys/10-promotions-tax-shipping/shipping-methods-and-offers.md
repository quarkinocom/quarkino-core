# Shipping methods and offers

A method is a way for a purchase to reach its buyer: a courier, a post office, a pickup counter. This file tells how one is made and given rules, and what a visitor is shown when they ask what delivery to their place costs.

## Who, and what must be true first

- **Making, changing or removing a method is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Visitor**, with nothing. **Delivery manager** with `shipping.list`, `.create`, `.edit`, `.destroy`.
- The `shipping` feature, for both sides.
- Sale rules of the product type ([sale rules](../05-content-model/sale-rules.md)): `shipping_active` (on by default), `shipping_allowed_methods` (empty means all).
- Zones and rates, unless the method prices itself by rules or charges nothing ([zones and rates](shipping-zones-and-rates.md)).
- Weight and size of the goods, from their own fields; a product without them weighs nothing.
- **Screen.** `shipping`; on the site, the product page, the basket and the checkout.

## The map

```mermaid
flowchart TD
  Q["Somebody asks for delivery"] --> A{"shipping_active"}
  A -->|"no"| X["Nothing, with the reason shipping.inactive"]
  A -->|"yes"| L["Enabled methods, narrowed by the live ids of shipping_allowed_methods"]
  L --> P{"Pickup: needs a pickup place, charges nothing, or PRIVATE_PICKUP"}
  P -->|"yes"| PU["pickup list, fee 0 unless a rule prices it"]
  P -->|"no, and no zone"| GONE["left out silently"]
  P -->|"no, a zone"| G{"Gates"}
  G -->|"one refuses"| GONE
  G -->|"all pass"| R{"Rate rules"}
  R -->|"some"| S["each in order, on the running fee"]
  R -->|"none"| Z{"A rate in the best matching zone that has one"}
  Z -->|"no"| GONE
  Z -->|"yes"| F["that fee"]
  S --> M["A member with free delivery: 0"]
  F --> M
  M --> C["A carrier's services cut to that method's own maxOffers"]
```

## Journeys

### J1. Set up a courier

**Where they are.** Commerce → Shipping → Methods: `GET /admin/shipping/methods`, by `sortOrder` then title; `q` searches key and title. Each row says `taxClassResolved`, `formResolved`, `mediaAssetResolved`: a false one is a warning the screen must show. It also says whether it can be offered at all: `offerable`, with `notOfferedReason` when no order can get it (`disabled`, `shipping_inactive`, `not_allowed`, `unknown_rule`, `no_zone`, `no_price`), `pricedBy` (`zones`, `rules`, `free`), `rateCount`, `zoneCount`, and `priceFrom`, the lowest zone rate in each currency. `GET /admin/shipping/methods/{id}` answers one, with `uses`: the rates and slots that go with it, and the deliveries to come that refuse its deletion; and `rulesPreview`: the fee after each rule for a fixed sample parcel (one piece of 1 kg worth 100.00), with `replacesRunningFee` on a rate rule that follows another and ignores the fee it left.

1. Key, title, courier's name, kind (`HOME_DELIVERY`, `PRIVATE_PICKUP`, `DIGITAL`), what it needs (`requiresAddress`, `requiresPickupLocation`, `requiresSlot`), whether it makes a parcel (`producesShipment`) and charges (`chargesRate`).
2. A tax class for the fee, if not the order's own ([classes](tax-classes-and-zones.md)); a form to ask at the checkout; a picture.
3. Rules, in an order. `GET /admin/shipping/descriptors` (`shipping.view`) says which types the instance has, in the language of the request, and for each the keys of its `config`: type, unit, `currency: "order"` for an amount with `currencyKey`, the key beside it that may name another currency (a fee, a threshold, a range's bounds, a price tier's bound: each is converted at the stored rate, and without a rate the method is not offered), `source` where the values are the keys of something (product kinds, entries, countries, regions, customer groups, carriers, currencies), `bound` where a number is the end of a band, `suggested` where there is a usual value to start from (a volumetric divisor of 5000, still required), whether it is required, and the pairs of which one is enough (`atLeastOneOf`). A list such as `tiers` holds the fields of its items. `lists` holds the product kinds this instance sells and the time zones a window may name. A rule's `collections` are entry ids (a product's collection and brand entries). A rule a module brought without a description comes with `fields: null`: edit its config as it is. The form is built from this, not from the list below. Two kinds:
   - **Gates**, which say whether: `destination`, `weight_range`, `dimension_limit`, `order_value_range`, `item_count`, `category_allow`, `category_deny`, `product_kind`, `customer_group`.
   - **Rates**, which say how much: `flat`, `tiered_by_price`, `tiered_by_weight`, `per_item`, `per_kg` (each started kilogram), `free_over_threshold`, `handling_fee`, `percent_of_subtotal` (hundredths of a per cent), `volumetric_weight`, `fragile_surcharge`, `provider_quote` ([carriers](carriers.md)).
     Gates go first wherever they stand. Rates go in order, each receiving the fee so far: "flat 9, then free over 100" works; "free over 100, then flat 9" charges 9 to everybody, as `flat` forgets what came before. Such a list is stored; the method's read flags the second rule with `replacesRunningFee` and shows the fee after each in `rulesPreview`.
4. `POST /admin/shipping/methods` → `201` with the method. Enabled unless said otherwise: **it is offered at once** wherever a zone rate or a rate rule prices it. So send `enabled: false`, price it, then switch on.

**Result.** The method exists; with a price, it is offered.

**If, and else.**

| What is different                                           | The answer                                                                                                      | What the person sees                                                                              | What they can do next                                |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| the key exists; a second click; a race                      | `409` `shipping.method_key_exists`                                                                              |                                                                                                   | another key, or reload                               |
| a capital or a space in the key                             | `400`                                                                                                           |                                                                                                   | `^[a-z0-9][a-z0-9_-]*$`, up to 60                    |
| a rule of an unknown type, or without what it needs         | `422` `shipping.rules_invalid`; `rules` has a key and its values                                                | a sentence naming the rule by its label and place, counted from one, and the setting by its label | correct                                              |
| a wrongly spelt key in a rule (`amountMinr`)                | `422` `shipping.rules_invalid`, `rules`: `shipping.rule_field_unknown`, naming the rule and the key             | a sentence naming the rule by its label and place, counted from one, and the setting by its label | compare with the descriptors                         |
| a negative amount or a fraction in a whole-number field     | `422` `shipping.rules_invalid`, `rules`: `shipping.rule_field_not_whole`, a tier item as `tiers[0].amountMinor` | the same                                                                                          | correct                                              |
| a tier list whose last tier has a bound                     | `201`                                                                                                           | above the last bound the last tier's fee is charged                                               | end with a tier without a bound if that is not meant |
| a tax class that is none                                    | `422` `taxClassKey`: `shipping.tax_class_not_found`                                                             |                                                                                                   | pick                                                 |
| a form or a picture that is none, or another organisation's | `422` `formId` / `mediaAssetId`, both at once: `shipping.form_not_found`, `shipping.media_asset_not_found`      |                                                                                                   | pick the instance's own                              |
| `requiresSlot` and no calendar                              | `201`                                                                                                           | refused later at the order: `checkout.delivery_window_missing`                                    | [set a window](delivery-windows-and-slots.md)        |
| no rate and no rate rule                                    | `201`, and never offered                                                                                        | an invisible method                                                                               | add one                                              |
| `maxOffers: 0`                                              | `400` (1 to 50, or null)                                                                                        |                                                                                                   |                                                      |
| lost answer                                                 | the key decides: the second press is `409`                                                                      |                                                                                                   | reload                                               |

**What else changes.** Audit `shipping.create`, `resource: method`.

**Order and time.** Nothing is held back: the next quote has it, the shared answer of the public route within five minutes.

**Can it be taken back.** J2, J3.

### J2. Change a method, or rest it

1. `PATCH /admin/shipping/methods/{id}` with what changed → `200`. `rules` replaces the whole list. The key can be changed as well.
2. To rest it: `enabled: false`. A buyer holding it on the checkout page gets `400` `checkout.shipping_option_invalid`.
3. To offer some methods only for a type of thing: `shipping_allowed_methods` in the sale rules, not here.

**Result.** The next quote. Orders keep the title and courier they were made with.

**If, and else.**

| What is different                                                         | The answer                                                                                        | What the person sees       | What they can do next       |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------- |
| gone meanwhile                                                            | `404` `shipping.method_not_found`                                                                 |                            | reload                      |
| a key that another has                                                    | `409`                                                                                             |                            |                             |
| a stored class or form that no longer exists, not mentioned in the change | `200` with the flag false                                                                         | a warning beside it        | clear it or pick another    |
| two people save                                                           | the last one wins; two lists of rules are not merged                                              | a colleague's rule is gone | reload before editing rules |
| `rules` sent back with a key stored before keys were checked              | `422` `shipping.rules_invalid`, `rules`: `shipping.rule_field_unknown`                            | the rule named             | take the key out            |
| another language                                                          | the title is translated in [translating records](../04-instance/translating-records.md), not here |                            |                             |

**What else changes.** Audit `shipping.update` without values. A changed key breaks nothing on orders, which keep the id and words; the applied rules stored on an order say the old key.

**Can it be taken back.** By hand. No history.

### J3. Remove a method

1. `DELETE /admin/shipping/methods/{id}` → `204`, or `409` `shipping.method_booked` while a delivery is still to come (today or later, in the method's zone) on one of its slots: switch the method off instead (see Fixed (F-147) in [delivery windows and slots](delivery-windows-and-slots.md)).

**Result.** Gone: the method, **its rates in every zone, its calendar, its slots and the past seats booked in them**. Orders keep title, courier and delivery date; `deliverySlotId` on them points at nothing.

**If, and else.**

| What is different                                    | The answer                                                                                                                          | What the person sees                                 | What they can do next  |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------- |
| a second click, two people at once                   | `404`                                                                                                                               |                                                      |                        |
| a draft had it                                       | its next change is refused                                                                                                          | `checkout.shipping_option_invalid`                   | another method         |
| **it was the only id in `shipping_allowed_methods`** | `204`; the id stays in the sale rule and is ignored; a list with no live id narrows nothing, so **every enabled method is offered** | methods the rule had kept out appear, without a word | name the methods again |
| it was one of several there                          | `204`; the dead id is ignored, the others still narrow                                                                              |                                                      | clean it               |

**What else changes.** Audit `shipping.delete`.

**Can it be taken back.** No. Prefer `enabled: false`; the screen should offer that first and count what would go.

### J4. A visitor asks what delivery costs

**Where they are.** A product page or the basket: "Delivery to … from …".

1. They choose a country, perhaps region and postcode → `GET /shipping/offers?country=XX&region=XX-07&postcode=07100` → `200` `{offers, pickup}`. No sign-in, no cart.
2. The page lists `offers` (needs an address) apart from `pickup`. Each has title and courier in the request's language, fee and currency, `approximate` when converted (with `rateUsedAt`), what it needs, and a calendar (`window`) if a day must be booked.
3. They see "from 9.90" and go on.

**Result.** Nothing is stored; nothing is promised.

**If, and else.**

| What is different                                           | The answer                                                  | What the person sees                                                                                                              | What they can do next                                                           |
| ----------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| no country, one letter or five, or a parameter of one's own | `400`                                                       |                                                                                                                                   | send two letters                                                                |
| nobody delivers there                                       | `200`, both lists empty                                     | "We do not deliver there yet", perhaps pickup                                                                                     | another address                                                                 |
| shipping switched off by the sale rule                      | `200`, empty, `unavailableReason: "shipping.inactive"`      | "Delivery is closed for now"                                                                                                      | later                                                                           |
| feature off                                                 | `404`                                                       | hide the box                                                                                                                      |                                                                                 |
| a country the instance has no row for                       | zones naming it still match; unions do not                  |                                                                                                                                   |                                                                                 |
| **the method is free over 100, and the basket holds 200**   | the fee below the threshold: the question carries no basket | 9.90 here, 0 at the checkout                                                                                                      | price the basket with `GET /cart/shipping-quote` ([cart](../12-buying/cart.md)) |
| **priced by weight**                                        | worked out for 0 grams: the first tier, or 0 per kilogram   | "0.00" here, 12 at the checkout                                                                                                   | the same: the basket's quote                                                    |
| a gate on value, number, or weight with a minimum           | judged on an empty basket: left out                         | a method appears only at the checkout, where no quote lists it                                                                    |                                                                                 |
| **a gate on category** (`category_allow`)                   | passes on an empty basket                                   | offered here; at the order the products' categories are asked, and one outside it is `400` `checkout.shipping_option_unavailable` | the basket's quote                                                              |
| a gate on the customer's group; a member's free delivery    | nobody is known here: left out, or the full fee             | the member sees a fee they will not pay                                                                                           | the basket's quote knows the buyer                                              |
| a zone made of divisions                                    | no parameter carries one: never matches                     | no offer, though the checkout would have one                                                                                      | the basket's quote takes `divisionId`                                           |
| another currency                                            | always the shop's default; no parameter                     | the page may convert, saying "about"                                                                                              |                                                                                 |
| another language                                            | titles translated; `vary: Accept-Language`                  | right to left as the page is                                                                                                      |                                                                                 |
| asked again within five minutes                             | the shared copy (`cache-control: public, max-age=300`)      | a switched-off method for five more minutes                                                                                       | the order refuses it                                                            |
| too many questions                                          | `429` by the general limit                                  | wait                                                                                                                              |                                                                                 |
| network gone                                                | nothing to repeat                                           |                                                                                                                                   | ask again                                                                       |

**What else changes.** Nothing.

**Order and time.** The fee that counts is worked out when the order is made, with lines, their categories, group, member and division [src/services/order/order-composition.ts:396-455]; `GET /cart/shipping-quote` asks the same question for the basket before. The only defence against a surprise is `expectedTotalMinor` ([checkout](../12-buying/checkout.md)).

**Can it be taken back.** Nothing to take back.

## Seen as a product

1. **Fixed (F-141):** an order asks a method's category rules with the categories its products are filed under (`src/services/order/order-composition.ts`).
2. **Fixed (F-142):** a basket above the last bounded tier pays that tier (`src/services/shipping/rules/rates.ts` `tierFor`).
3. **Fixed (F-143):** `maxOffers` limits the offers of its own method only (`src/services/shipping/shipping.service.ts`).
4. **Fixed (F-140):** a method that a carrier turns into several services is chosen by service: `shippingMethodKey` is the offer's `methodKey`. Without it such a method is a 422 `checkout.shipping_service_required` (`src/services/order/order-composition.ts`).
5. **Fixed (F-494):** `GET /cart/shipping-quote` prices the current basket (lines, sum, currency, buyer's group and benefits, `divisionId`) for a destination, `private, no-store`, as the checkout will. The public question still carries none of these, by design: a shared answer knows no person (`src/services/shipping/cart-quote.service.ts`).
6. **Fixed (F-495):** an id of a deleted method in the allow-list is ignored, and a list with no live id narrows nothing, at the offers and at the checkout alike (`src/services/shipping/shipping.service.ts` `liveAllowedMethodIds`). Note that removing the only allowed method so opens every other one (J3).
7. **Fixed (F-496):** the method's read carries `rulesPreview`, the fee after each rule for a sample parcel, and `replacesRunningFee` on a rate rule that ignores the fee before it. A flag, not a refusal: such a list is still stored (`src/services/shipping/rate-preview.ts`).
8. **Fixed (F-497):** a rule's config is checked against the fields it declares: a key it does not read is `shipping.rule_field_unknown`, a fraction or negative in a whole-number field `shipping.rule_field_not_whole`, both under `422` `shipping.rules_invalid` (`src/services/shipping/rules/registry.ts` `checkFields`). A module's rule that declares no fields is not checked so.
9. The public answer carries `zoneKey` (the zone's id) and `appliedRules`; the basket tells customers no such thing. A decision to make once.
10. The methods screen and the public answer never say **why** a method was left out, though the engine works out a reason for each [src/services/shipping/quote.ts].
11. Stale: the scenario of the deletion still says the second of two at once is a 500; it is `404` now [src/services/shipping/shipping-admin.service.ts `deleteShippingMethod`].

## Operations told here

| Operation                             | Where | Scenario                                                                                 |
| ------------------------------------- | ----- | ---------------------------------------------------------------------------------------- |
| `GET /admin/shipping/descriptors`     | J1    | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_descriptors.md)   |
| `GET /admin/shipping/methods`         | J1    | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_methods.md)       |
| `GET /admin/shipping/methods/{id}`    | J1    | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_methods_id.md)    |
| `POST /admin/shipping/methods`        | J1    | [scenario](../../endpoints/scenarios/admin-shipping/POST_admin_shipping_methods.md)      |
| `PATCH /admin/shipping/methods/{id}`  | J2    | [scenario](../../endpoints/scenarios/admin-shipping/PATCH_admin_shipping_methods_id.md)  |
| `DELETE /admin/shipping/methods/{id}` | J3    | [scenario](../../endpoints/scenarios/admin-shipping/DELETE_admin_shipping_methods_id.md) |
| `GET /shipping/offers`                | J4    | [scenario](../../endpoints/scenarios/shipping/GET_shipping_offers.md)                    |
