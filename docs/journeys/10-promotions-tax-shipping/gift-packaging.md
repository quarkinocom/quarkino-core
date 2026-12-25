# Gift packaging

The wrappings a shop offers with a basket: a box, a bag, a ribbon. Each has a price for every
currency it is sold in. The buyer picks one in the basket (told in [12-buying/cart.md](../12-buying/cart.md),
J4); the order then holds it as a line of its own.

## Who, and what must be true first

- **Delivery manager** with `shipping.list`, `.view`, `.create`, `.edit`, `.destroy`, all from
  `shipping:manage`. The `cart` feature.
- At least one active currency: an option is offered only in a basket whose currency it has a price for.
- **Screen.** `shipping`, the Gift packaging tab.

## The map

```mermaid
stateDiagram-v2
  [*] --> Offered: "created, active, priced in the basket's currency"
  Offered --> Hidden: "isActive false, or no price in that currency"
  Hidden --> Offered: "isActive true, a price added"
  Offered --> [*]: "deleted"
  Hidden --> [*]: "deleted"
  state Offered {
    Chosen: "a basket chose it: charged in the basket, a line on the order"
  }
```

## Journeys

### J1. Offer a wrapping

**Where they are.** Shipping → Gift packaging: `GET /admin/gift-packaging` → the shop's options, by
`position` then name, each with its `prices` and `missingCurrencies`: the active currencies it has no
price in, where no basket is offered it.

1. `POST /admin/gift-packaging` with `key` (letters, digits, `_` and `-`, kept in lower case), `name`,
   an optional `nameKey` (a message key, read in the buyer's language before `name`), `imageAssetId`,
   `position`, `isActive` and `prices` (`[{currencyCode, amountMinor}]`) → `201` `{ option }`.
2. A screen opened by link reads one: `GET /admin/gift-packaging/{id}`.

**Result.** Every basket in a priced currency lists it in `giftPackagingOptions`, at that price.

**If, and else.** A key the shop already has: `409` `gift_packaging.key_taken`. A currency twice: `422`
`gift_packaging.currency_repeated` at `prices`; a currency the instance does not know: `422`
`gift_packaging.currency_unknown`, naming it. A key that is not one: `400`. A price of 0 is allowed: the
wrapping is offered and free.

**What else changes.** Audit `gift_packaging_option.create`. **Order and time.** The next basket read
sees it; nothing is cached. **Can it be taken back.** Yes: edit it or delete it.

### J2. Change a price, or stop offering one

1. `PATCH /admin/gift-packaging/{id}` with any of the fields → `200` `{ option }`. `prices`, when sent,
   **replaces** the list: a currency left out is no longer priced.

**Result.** A basket that had chosen it is charged the new price on its next read. A basket whose
choice is switched off (`isActive: false`) or no longer priced in its currency loses it on its next
read: the flag goes off, nothing is charged, and the read says so once, in `giftPackagingDropped`.

**If, and else.** An unknown id: `404` `gift_packaging.not_found`. An empty body: `400`. The same
refusals as J1 for keys and prices.

**What else changes.** Audit `gift_packaging_option.update`. **Order and time.** An order already
placed keeps the name and price it was placed with: they are written on its line. **Can it be taken
back.** Yes, by another edit; a basket that lost its choice must choose again.

### J3. Remove one

1. `DELETE /admin/gift-packaging/{id}` → `200` with the option as it was.

**Result.** The option and its prices are gone. A basket that had chosen it has its wrapping turned
off in the same transaction, and is charged nothing: it is not moved to another option. Unlike J2
the read does not say so (`giftPackagingDropped` stays null): the row that would say which option it
was is gone. Orders keep their packaging line.

**If, and else.** A second click: `404`. **What else changes.** Audit `gift_packaging_option.delete`.
**Can it be taken back.** No; create it again.

### J4. The packaging on the order

**Where they are.** A buyer at the checkout, with a wrapping chosen in the basket.

1. `POST /checkout/preview` shows it inside `money.subtotalMinor`, and apart as
   `money.giftPackagingMinor`.
2. `POST /checkout` places the order with one more line: `origin: "gift_packaging"`, `kind:
"GIFT_PACKAGING"`, the option's name as `title`, its key as `reference`, quantity 1, no product.

**Result.** The line is taxed as the goods are, where they are delivered, and is never shipped,
weighed or held: it does not count toward a method's free-shipping threshold or a per-piece fee, and
stock is untouched. Its kind is stored, so the desk's recomposition and an edit of the order read the
same answer. A code's discount is the one the basket showed. The basket's total and tax, the
preview's and the order's are the same sum (`test/endpoint/cart/gift-packaging.test.ts` S3, S7). The invoice lists it; a refund of it is the refund of
a line.

**If, and else.** A wrapping priced 0 is a line at 0 too, with its name and key, so the shop knows
which wrapping to use. The invoice prints it at 0. A refund, partial or whole, credits only the
lines with a price, and a credit naming the wrapping alone is refused 409
`invoice.nothing_left_to_credit`. The desk's recomposition leaves it at 0 and spreads a code's
discount over the other lines (S9). Buying the order again (`POST /me/orders/{id}/reorder`)
skips the packaging line silently: it is chosen again on the basket.

## Seen as a product

1. One choice per basket (`scope: "cart"`): wrapping each piece apart is not offered. The table has
   room for it (`CartGiftPackaging.scope`).
2. The option's picture is a reference to a media asset, not checked to exist when it is set.

## Operations told here

| Operation                           | Where | Scenario                                                                                     |
| ----------------------------------- | ----- | -------------------------------------------------------------------------------------------- |
| `GET /admin/gift-packaging/`        | J1    | [scenario](../../endpoints/scenarios/admin-gift-packaging/GET_admin_gift-packaging.md)       |
| `POST /admin/gift-packaging/`       | J1    | [scenario](../../endpoints/scenarios/admin-gift-packaging/POST_admin_gift-packaging.md)      |
| `GET /admin/gift-packaging/{id}`    | J1    | [scenario](../../endpoints/scenarios/admin-gift-packaging/GET_admin_gift-packaging_id.md)    |
| `PATCH /admin/gift-packaging/{id}`  | J2    | [scenario](../../endpoints/scenarios/admin-gift-packaging/PATCH_admin_gift-packaging_id.md)  |
| `DELETE /admin/gift-packaging/{id}` | J3    | [scenario](../../endpoints/scenarios/admin-gift-packaging/DELETE_admin_gift-packaging_id.md) |
