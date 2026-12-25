# Promotions, tax and shipping

Everything that stands between the price of a thing and the sum somebody pays: the sale that cuts the price, the code
that takes something off the basket, the tax that is in it or on top of it, and the fee for bringing it. Almost all of
it is work at a desk. The buyer meets the results, in the catalogue, in the basket and at the checkout, and one route
here is theirs: the list of ways a parcel can reach a country.

## Who takes part

| Who                              | What they do here                                                                    | What lets them                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Visitor                          | asks what delivery to a country costs; types codes in the basket (told in 12-buying) | nothing; the `shipping` feature                                                      |
| Merchandiser                     | campaigns, codes, promotions behind codes                                            | `coupons.list`, `.view`, `.create`, `.edit`, `.destroy`, all from `coupons:manage`   |
| Publisher of promotions          | makes a promotion's draft the rules people redeem under                              | `coupons.publish.create`, from `coupon_publish:manage`                               |
| Bookkeeper                       | tax classes, zones and rates; asks what would be charged                             | `tax.list`, `tax.create`, `tax.edit`, from `settings:manage`                         |
| Customer service                 | a customer's business details, VAT number and exemption                              | `users.view`, `users.edit`                                                           |
| Whoever vouches for a VAT number | confirms it, which can make a sale tax-free                                          | `users.tax_confirm.create`, from `tax_confirm:manage`                                |
| Delivery manager                 | zones, methods, fees, calendars, seats, carriers                                     | `shipping.list`, `.view`, `.create`, `.edit`, `.destroy`, all from `shipping:manage` |
| The system                       | asks the clock at every price; claims and gives back uses; mails about lapsing rates |                                                                                      |

The `fulfillment` system role is given `coupons:manage` and `shipping:manage`, and neither tax nor publishing nor
confirming: it can write a promotion and not publish it [src/services/authz/system-roles.ts]. Those three are the
super-admin's and the developer's until a role is made for them.

## The map

```mermaid
flowchart TD
  P["A price: typed, or from a price list (09-catalogue)"] --> K["campaigns: cut the price"]
  K --> F["a price filter of a module, if any"]
  F --> B["The basket (12-buying)"]
  R["coupon-rulebooks: what a promotion does"] --> C["coupons: the words people type"]
  C --> B
  B --> D["Discount, spread over the lines"]
  Z["shipping-zones-and-rates: where, and how much"] --> M["shipping-methods-and-offers: by what"]
  W["delivery-windows-and-slots: when"] --> M
  A["carriers: by whom"] --> M
  M --> O["The order is worked out"]
  D --> O
  T["tax-classes-and-zones"] --> S["tax-rates: how much, from when"]
  S --> O
  V["customer-tax-and-vat-ids: for whom none"] --> O
  O --> X["Checkout (12-buying) or the desk (11-order-desk) freezes it all on the order"]
```

The order of things is fixed: price list, then campaign, then filter, then code, then delivery, then tax
[src/services/catalog/price-resolver.ts, src/services/order/order-composition.ts]. A code is worked out on prices that a
campaign has already cut. A code never touches the delivery fee, also when it says it does (see
[coupons](coupons.md), Seen as a product).

## The states records move through

```mermaid
stateDiagram-v2
  state "Campaign" as ca {
    [*] --> Waiting: "startsAt ahead"
    Waiting --> InForce: "the clock"
    InForce --> Over: "endsAt reached"
    InForce --> Off: "isActive false"
    Off --> InForce: "isActive true"
    Over --> InForce: "endsAt moved"
  }
  state "Use of a code" as us {
    [*] --> HELD: "order made"
    HELD --> CONFIRMED: "order paid"
    HELD --> RELEASED: "cancelled or expired unpaid"
    CONFIRMED --> RELEASED: "cancelled, or given back by an operator"
  }
  state "Promotion" as pr {
    [*] --> Draft
    Draft --> Version1: "publish"
    Version1 --> Version2: "publish again"
  }
```

| Record                   | States                                                           | What moves it                                                         |
| ------------------------ | ---------------------------------------------------------------- | --------------------------------------------------------------------- |
| Campaign                 | off or on; before, inside or after its dates                     | an operator and the clock; nothing runs at the boundary               |
| Code                     | on or off, read at every price: the one switch that acts at once | an operator                                                           |
| Promotion (rulebook)     | a draft, and versions that never change; the newest is in force  | publishing; there is no un-publishing                                 |
| Code on a basket         | carried with the version of its rules at that moment             | the buyer; each later read may drop it                                |
| Tax class, zone          | there or not; one class is the default                           | an operator; a zone can be deleted, a class cannot                    |
| Tax rate                 | active or not; inside its dates or not                           | an operator and the clock; no route deletes one                       |
| VAT number               | none, format only, confirmed by hand, refuted by hand            | customer service, and the one who vouches                             |
| Exemption                | none, in date, lapsed                                            | customer service and the clock                                        |
| Shipping method, carrier | on or off                                                        | an operator                                                           |
| Seat in a delivery slot  | booked, released                                                 | an order being made and being cancelled; a deleted slot takes it away |

## The files

- [Campaigns](campaigns.md): a sale on the price itself, for a while.
- [Coupons](coupons.md): the codes, their rules, switching them off.
- [Coupon rulebooks](coupon-rulebooks.md): one promotion with drafts, versions and many codes.
- [Tax classes and zones](tax-classes-and-zones.md): what kinds of thing there are, and what places.
- [Tax rates](tax-rates.md): how much, from when until when, and asking what would be charged.
- [Customer tax and VAT numbers](customer-tax-and-vat-ids.md): the business, the number, the certificate.
- [Shipping zones and rates](shipping-zones-and-rates.md): places, and the fee for each.
- [Shipping methods and offers](shipping-methods-and-offers.md): the ways to deliver, their rules, and what a visitor is shown.
- [Delivery windows and slots](delivery-windows-and-slots.md): days, hours and seats.
- [Carriers](carriers.md): who carries it, and the secrets to talk to them.
- [Gift packaging](gift-packaging.md): the wrappings a basket may choose, priced per currency, and the line they make on the order.

## The neighbours

Rules for all folders: [the journeys' README](../README.md).

| Folder                                            | What it holds that this one leans on                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [01-access](../01-access/README.md)               | sign-in and roles                                                                                                               |
| [02-people](../02-people/README.md)               | the customer's own [tax profile](../02-people/tax-profile.md) and addresses                                                     |
| [03-governance](../03-governance/README.md)       | the audit log, bulk deletion of coupons, saved views that name an audience, organisations                                       |
| [04-instance](../04-instance/README.md)           | features, settings, [places](../04-instance/places.md), translating a badge, a coupon's text and a method's title               |
| [05-content-model](../05-content-model/README.md) | [sale rules](../05-content-model/sale-rules.md): the per-type switches named in every file here                                 |
| [06-editorial](../06-editorial/README.md)         | the product, its price, its weight and size                                                                                     |
| [07-site](../07-site/README.md)                   | media and forms                                                                                                                 |
| [09-catalogue](../09-catalogue/README.md)         | price lists, customer groups, currencies and their rates                                                                        |
| [11-order-desk](../11-order-desk/README.md)       | the desk's drafts, [their delivery and codes](../11-order-desk/draft-delivery-and-finalising.md), cancelling, giving a use back |
| [12-buying](../12-buying/README.md)               | [codes in the cart](../12-buying/codes-in-the-cart.md) and [checkout](../12-buying/checkout.md), where all of this is spent     |
| [13-money](../13-money/README.md)                 | [membership plans](../13-money/membership-plans.md), which can make delivery free; the payment of what was worked out           |
| [14-messaging](../14-messaging/README.md)         | the mails about a tax rate about to lapse and a delivery fee that cannot be quoted                                              |

## What is true of every admin screen here

Told once, and not repeated in each table.

- No session is `401`, no permission `403`. None of these routes asks for a step-up.
- **Reach.** Coupons and rulebooks belong to an organisation: one of another organisation is answered as one that does not
  exist, `404`. Campaigns, tax and everything of shipping belong to the whole instance: whoever may edit them edits them for
  every organisation on it. Only deleting a tax zone asks whether the caller speaks for the instance.
- **Features.** `coupons` off: campaigns, coupons and rulebooks are `404`. `shipping` off: all of shipping is `404`, the
  public offers too. Tax has no feature of its own [src/modules/commerce/module.ts:105-163].
- A body of the wrong shape, or with a key nobody declared, is `400` `REQUEST_VALIDATION`; so is an empty `PATCH`. A value
  well formed and wrong is `422` with the field in `details.fields`.
- Sentences in `details.fields` are keys, except where a table says "in English": there the server sends a ready sentence,
  the same in every language. A screen in another language shows it as it is, left to right.
- Lists page with `page` and `pageSize`, sort by the named columns, and most take `q` and date ranges. Nothing found is
  `200` with an empty list and `total: 0`.
- **No write takes an idempotency key and none takes `If-Match`.** Two people saving one form: the last one wins, silently,
  for the fields each sent. After a lost answer, read again before offering the button
  ([foundation](../../admin-panel/foundation.md)).
- Nothing here pushes to open screens. A colleague's change shows after a reload.
- An order that exists keeps what it was worked out with: prices, tax, fee, versions of codes. Nothing in this folder
  changes an order; a **draft** of the desk is worked out again at its next change.
- Money goes out as whole minor units with a currency beside it. The screen formats it, in the reader's digits and direction.
