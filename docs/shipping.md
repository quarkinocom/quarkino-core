# Shipping

_(M29 T29.21 — the shipping module as a rule engine.)_

A shipping fee used to be a bare integer, a zone used to be a bag of country
codes, and "the EU ships free" used to be a line of code. None of that is true
any more: the fee is a **rule pipeline**, the zone reaches down to the ISO
3166-2 subdivision and the postcode, and the free-EU rule is a **union zone with
a flat-0 rate** — data, like everything else.

## Zones — most specific wins

A destination (`country`, optional `region`, optional `postcode`, plus whether
the country is in the customs union) is matched against every zone at four
levels, and the **most specific match wins**:

```
postcode pattern  →  region code  →  country code  →  union
```

So an overlapping country zone and postcode zone resolve to the postcode zone,
and "an on-demand courier serves Tehran and Karaj only" is a zone with
`regionCodes: ["IR-23", "IR-30"]`. Matching is a pure function
(`src/services/shipping/zone-match.ts`) with a table-driven test; postcode
patterns are a simple `*`/`?` glob, anchored and injection-safe.

A destination that matches no zone yields **no offers** — never an error.

## The rule engine

Each method carries `rules: [{ type, config }]`, validated against a registry on
write (an unknown type is a `422` naming the index and the type). Two kinds, in
the coupon engine's handwriting:

- **gate** — decides whether the method is offered at all. Any failing gate
  makes it unavailable **with a reason**; €0 is never the answer to "can't ship
  this". Gates: `destination`, `weight_range`, `dimension_limit`,
  `order_value_range`, `item_count`, `category_allow`, `category_deny`,
  `product_kind`, `customer_group`.
- **rate** — what the fee IS. Rate rules **compose in authored order**, each
  receiving the running fee. Rates: `flat`, `tiered_by_price`,
  `tiered_by_weight`, `per_item`, `per_kg`, `free_over_threshold`,
  `handling_fee`, `percent_of_subtotal`.

A method with **no rate rule** falls back to its per-`(method, zone)`
`ShippingRate` row — which is how the seeded UK/RoW amounts and the free union
zone keep working unchanged. A method with **neither a rate rule nor a rate
row** is unavailable, not free.

The engine (`quoteShipping`) is pure: the zone, the exchange rates and the line
weights are all resolved upstream and injected. Weight and dimensions come from
a `shipping` content-field group on the entry (`weight_grams`, `length_mm`,
`width_mm`, `height_mm`); absent ⇒ 0, never a crash.

## Currency

A rate row or a `flat`/tier rule may be authored in another currency. It is
converted to the order currency at quote time through the T29.1 exchange-rate
registry and flagged **approximate** — a converted fee is a courtesy, exactly
like a converted price. Every amount stays an integer in the currency's minor
unit, 0-decimal currencies included. A rate that cannot be converted (no rate
configured) keeps its figure and is marked approximate rather than crashing.

## Tax on the fee

A method may set `taxClassKey`. When it does, the fee is taxed at that class
(`own_class` basis) while the goods keep theirs — a reduced-rate courier and
standard-rate goods coexist in one order.

## What the method IS — flags, not an enum

The old `DeliveryType` enum is being retired the way `OrderStatus` was
(T29.13). Behaviour now comes from flags on the method:

| flag                     | meaning                                   |
| ------------------------ | ----------------------------------------- |
| `requiresAddress`        | checkout collects a shipping address      |
| `requiresPickupLocation` | a pickup point instead of an address      |
| `requiresSlot`           | a delivery window must be booked (T29.22) |
| `producesShipment`       | a parcel exists to track (T29.23)         |
| `chargesRate`            | a fee is quoted; pickup is free           |

`deliveryType` is kept for display and back-compat; checkout asks the flags.

## Delivery windows & slots (T29.22)

A method may deliver only on booked days and time bands. `ShippingWindowConfig`
carries the rules of a delivery-windows screen — `leadDays`, `maxAdvanceDays`,
`closedWeekdays`, `holidays`, a `cutoffTime` and a `timezone`. The pure
`resolveBookableDates(config, now)` (`src/services/shipping/windows.ts`) turns
them into the list of dates a customer may pick: lead days push the earliest
forward, a passed cut-off costs a day, closed weekdays and holidays drop out, and
**everything is computed in the method's timezone** — a 14:00 Rome cut-off is
14:00 in Rome. All date arithmetic is anchored at UTC noon, so a daylight-saving
change never shifts or drops a day. It is unit-tested against a frozen clock.

`ShippingSlot(startTime, endTime, capacity)` is a band on those days. Capacity is
the count of live `SlotBooking` rows for a **(slot, date)** — never a cached
counter, so it cannot drift. Checkout books one seat **inside the order
transaction**, serialised by a transaction-scoped Postgres advisory lock on the
(slot, date): two checkouts racing for the last seat resolve to exactly one
success and one `409`, and a full slot rolls the order back with the booking
rather than leaving an orphan. A booking is bound to its `orderId` (a customer
can never book a seat they did not pay for), and cancelling or refunding the
order frees it through the workflow effect `effect.release_slot_booking`.

## Per-method checkout fields (T29.22)

A method may point `formId` at an **M9 form** rather than a second field system.
Its answers are validated by the same engine the public forms use — a missing
required field is a `422` naming it — and the cleaned answers are snapshotted onto
`Order.deliveryFormAnswers`, frozen so a later edit to the form never rewrites
what the customer actually answered. The offer surfaces its bookable `window`
(dates, slots, remaining seats) so the storefront shows a date picker exactly when
there is one to show.

## Frozen onto the order

The chosen method's key, the zone that priced it, the rule types that
contributed and the resulting fee are written to `Order.rulesSnapshot.shipping`.
Reprinting an old invoice reproduces the fee without consulting live rules.

## Carriers, shipments & tracking (T29.23)

A carrier is a configured account (`ShippingCarrier`) driven by a
**`ShippingProvider`** — the one seam that touches a real courier's API, in the
notification-provider registry's handwriting. A provider owns four verbs:

| verb             | does                                                        |
| ---------------- | ----------------------------------------------------------- |
| `quote`          | live rates for a destination (fan out to one offer each)    |
| `createShipment` | books a parcel and returns its tracking code / label / cost |
| `track`          | pulls the shipment's checkpoints                            |
| `cancel`         | voids a booked shipment                                     |

Adding a provider is a new file that implements the port, contributed through a
module manifest's `shippingProviders` (M72 T72.4) — nothing in the engine, the
effects, or the admin API changes. `defineShippingProvider` holds it to the four
verbs at boot. **No real provider is implemented
on purpose.** The only built-in is **`manual`**: it is not a stub but the honest
description of a shop that dispatches by hand — `quote` returns nothing, `track`
returns nothing live, and `createShipment` records the admin-entered tracking
code. Making the manual flow the first provider (rather than a special case) is
what proves the seam carries it with no branching.

A method prices itself through a carrier with the **`provider_quote`** rate rule
(`config: { carrierKey }`). Its live quotes are resolved upstream of the pure
engine (async) and injected; **no enabled carrier ⇒ the method is unavailable
with `carrier_unavailable`**, never €0 and never a crash.

Quoting, booking and follow-up attach to the **order-workflow effect registry**
(T29.13): an owner points a transition at `effect.create_shipment` (in-tx,
idempotent per `order:transition`) or `post.fetch_tracking` (post-commit, a
carrier failure never rolls the move back) from the admin API, with no deploy.
Split shipments are `Shipment` + `ShipmentItem` rows; `Order.trackingCode` /
`shippingCourier` are back-compat **mirrors** of the latest shipment.

Per-carrier availability reuses the T29.21 GATE rules (a local courier gated on
`destination`, an international one on a country set) — no second rule system.

🔒 Carrier **credentials** are encrypted with the T10.1 secret box, never returned
by any endpoint (the admin read shows only which fields are set), never logged
(`*.credentials` is in `LOG_REDACT_PATHS`). The inbound tracking-callback route
`POST /webhooks/carrier/:providerKey` verifies an HMAC signature **before**
touching any order — declared even though no provider consumes it yet. Deleting a
carrier keeps its historical shipments (the carrier key is snapshotted; the FK is
`SET NULL`).
