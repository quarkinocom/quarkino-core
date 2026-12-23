# Browsing the shop

How a person finds something to buy: the grid, the filters beside it, a brand's or a collection's page, the
product, and the size. Every figure on the way is theirs: their group's price, their language's words, the
products they may see. Nothing here writes anything.

## Who, and what must be true first

- **Actors.** A visitor, or a signed-in customer. A session that has run out, is for a deactivated account, or is
  only half of a two-factor sign-in is treated as a visitor, never as an error.
- **Switch.** The `catalog` feature. Off, every path here is `404` as if it had never been built.
- **Records.** Content types `product`, `brand` and `collection`, and published entries of them. A product needs a
  price in some currency to show one, and at least one unit on sale to be bought. The filters come from the
  product type's fields: a `SELECT` field with `facet: true`, active and publicly readable.
- **Settings.** `pricing_enabled` off removes every price. `campaigns_enabled` off leaves the price before any
  campaign. The instance's default currency, or the sale rule's main one, is what is shown to a person who asked
  for none. `reports_timezone` decides when a sale window's day begins.
- **Storefront.** `X-Storefront-Key` names the organisation whose shop is read. A key nobody issued, or a revoked
  one, is `400` `storefront.unknown_key` on every call.

## The map

```mermaid
flowchart TD
  A["GET /catalog/products"] -->|"nothing matches: 200, total 0"| E["Empty grid: widen the filters"]
  F["GET /catalog/facets"] --> A
  B["GET /catalog/brands"] --> B1["GET /catalog/brands/{slug}"] --> D
  C["GET /catalog/collections"] --> C1["GET /catalog/collections/{slug}"] --> D
  A --> D["GET /catalog/products/{slug}"]
  D -->|"members only, with a teaser"| T["Teaser: sign in or join"]
  D -->|"draft, deleted, unknown, hidden: 404"| N["Not found"]
  D -->|"only in another language: 404 with the languages"| N2["Not in this language"]
  D -->|"has variants"| V["GET /catalog/products/{slug}/variant"]
  V -->|"variant null"| D
  V --> K["Cart (12-buying)"]
  D -->|"no variants, in stock"| K
  D -->|"sold out"| W["Waitlist"]
```

## Journeys

### J1. Fill the grid and narrow it

**Where they are.** The shop's listing page. It holds a filter panel, a sort menu, a currency menu if the shop
shows more than one, and a grid.

1. The page opens → `GET /catalog/products` with `page=1` and the instance's page size (24 unless asked, 100 at
   most) and `currency` if the visitor once chose one. Back come cards: title, slug, brand, price, picture,
   availability, the `featured` and `bestSeller` marks, and `total`. The grid draws from a card alone; no second
   call is needed per product.
2. Beside it → `GET /catalog/facets` with the same filters. Back come three families: `brand`, `availability` and
   `attributes`, each option with a count. A family with nothing in it is present and empty, so the panel keeps its
   shape. Labels are in the reader's language; the values are the same in every language and are what is sent back.
3. They tick Black, then Blue → `attribute=colour:black&attribute=colour:blue`. Two values of one key widen
   (black **or** blue); a second key narrows (**and** size M). Both calls go out again together: the counts must
   narrow with the grid.
4. They choose a brand (the brand's entry id, not its slug), a price band, "on sale", "in stock", or type in the
   search box → `brand`, `priceMin`/`priceMax`, `onSale`, `availability`, `search`. The search reads title,
   reference and tagline, and any part of a word.
5. They sort → `sort=newest|price_asc|price_desc|featured`, and page → `page=2`.

**What each price on a card says.** The resolver takes the first of these that exists
[src/services/catalog/price-resolver.ts]:

| Order | Where the number is from                                                  | `source`                                                              | What the screen should show                                  |
| ----- | ------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------ |
| 1     | the one price list that applies to this person, in the currency asked for | `price_list`                                                          | the price                                                    |
| 2     | the price typed for the product in that currency                          | `authored`                                                            | the price                                                    |
| 3     | the product's base price, converted at the latest rate in force           | `converted`, `approximate: true`, `rateUsedAt`, `transactionCurrency` | "about", and what will really be charged                     |
| 4     | the base price as it stands, because there is no rate                     | `base`                                                                | the price in the base currency, though another was asked for |
| 5     | nothing                                                                   | no price                                                              | no price and no buy button                                   |

A campaign then changes the figure and names itself in the reader's language. A product whose variants differ has
`priceRange` as well. Every card carries `variants`, the same list the product's page has (`id`, `code`, `options`,
`price`, `availability`), empty for a product without variants: a grid can show the sizes and put one in the basket
with `POST /cart/lines {productId, productUnitId: variants[n].id}` without opening the product. Option labels are
the page's alone. A unit's own typed price beats its product's. A group may be shown prices without tax
(`displayMode: EXCLUSIVE`); the card says which.

**Result.** The grid shows published products of this shop that this person may see. Nothing is recorded by these
two calls.

**If, and else.**

| What is different                                                                        | The answer                                                  | What the person sees                                   | What they can do next                                                               |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Nothing matches                                                                          | `200`, `total: 0`, every facet family empty                 | an empty grid                                          | clear a filter; the panel is still there                                            |
| `attribute=colour` with no value                                                         | `400` `content.filter_attribute_malformed`                  | the page's own error                                   | a bad link: drop the filter and go on                                               |
| an attribute the type does not filter by, or an old bookmark after the field was removed | `400` `content.filter_unknown_field`                        | the whole grid fails                                   | the page should drop the parameter and ask again, or a saved link is a **dead end** |
| more than twenty attributes                                                              | `400` `content.filter_too_many`                             | an error                                               | untick some                                                                         |
| a filter that has no index, on a shop of more than about 50,000 rows                     | `400` `content.filter_surface_too_large`, naming the filter | an error                                               | use another filter [src/services/content/filters/registry.ts]                       |
| `pageSize=101`, `page=0`, an unknown sort or parameter                                   | `400` `REQUEST_VALIDATION`                                  | a bug in the page                                      |                                                                                     |
| page beyond the last                                                                     | `200`, no products, the real `total`                        | an empty page                                          | back to page 1                                                                      |
| a currency the shop does not have, or has switched off                                   | `404` `currency.not_found`                                  | the grid fails because of a remembered choice          | forget the choice and ask without it                                                |
| the pricing feature is off                                                               | `200`, no `price` on any card                               | a catalogue without prices                             |                                                                                     |
| the session ran out between two pages                                                    | `200` as a visitor                                          | prices change under them, members-only products vanish | sign in                                                                             |
| lost network                                                                             | nothing changed                                             |                                                        | ask again; safe any number of times                                                 |
| a right-to-left language                                                                 | labels translated, amounts are integers in minor units      | the page lays out and formats                          |                                                                                     |

**What else changes.** Nothing is written. Every answer says `Cache-Control: public, max-age=60`
[src/routes/catalog/catalog.routes.ts:32], with `Vary` on the language and the storefront key. The facet counts are
kept for 60 seconds under a key of the filters, the entitlements, the storefront and the language.

**Order and time.** Publishing or editing a product clears the counts at once. A hold, a sale, an import or a stock
movement does not, so "In stock (12)" may be up to a minute old while the grid below it is fresh. A product that
appears or sells between page 1 and page 2 shifts the rows: one may be seen twice or missed. A campaign that starts
at noon is on the grid at noon, plus up to a minute in any cache. `bestSeller` is worked out elsewhere and not by
this read.

**Can it be taken back.** Nothing to take back.

### J2. Open the product

**Where they are.** They pressed a card, or followed a link from outside.

1. `GET /catalog/products/{slug}`, with `currency` if chosen → the product: its fields, sections, pictures, price,
   engagement counts and search-engine data. A product sold by variant also carries `options` (each with a label in
   the reader's language and values, each value saying `available` and holding its own pictures) and `variants`
   (each with `id`, `code`, `options`, `price`, `availability`). A product without variants has neither key.
2. The page draws one price and one button, or a chooser, from this single answer. `saleWindow` says whether the
   product may be bought today: `{open: true}`, or `{open: false}` with `reason` `not_yet` or `ended` and the day.

**Result.** The person knows what it is, what it costs them, and whether it can be had.

**If, and else.**

| What is different                                                    | The answer                                                   | What the person sees                       | What they can do next                                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| never existed, a draft, scheduled for later, deleted, another shop's | `404` `content.not_found`, the same bytes for all            | not found                                  | back to the grid; nothing betrays a launch to come                                            |
| exists, but not in the language the route reads                      | `404` `content.locale_not_available` with `availableLocales` | "not in this language"                     | the page cannot offer the other one through this route: **dead end**, see _Seen as a product_ |
| members only, the gate shows a teaser                                | `200` with the teaser and what opens it                      | a taste and a way in                       | sign in, join                                                                                 |
| members only, no teaser                                              | `404` `content.not_found`                                    | not found                                  | a member who forgot to sign in is told nothing                                                |
| sold out                                                             | `200`, `availability: sold`                                  | no button                                  | [the waitlist](back-in-stock-waitlist.md)                                                     |
| held by somebody else                                                | `200`, `reserved`                                            | "reserved"                                 | wait, or ask to be told                                                                       |
| before or after its sale window                                      | `200`, `saleWindow.open: false`                              | the day it opens or the day it ended       | come back; buying is refused in the cart                                                      |
| no price in any currency                                             | `200` without `price`                                        | no price                                   | ask the shop                                                                                  |
| unknown currency                                                     | `404` `currency.not_found`                                   | the same `404` status as a missing product | the page must read the key to tell them apart                                                 |
| the product's variants were all retired                              | `200`, `sold`, no `options`                                  | sold out                                   | nothing: a product page waitlist is refused too                                               |

**What else changes.** Nothing by this call. Counting the visit is another operation.

**Order and time.** The page is a photograph, up to 60 seconds old. The cart decides again: price, availability,
window and stop-sell are read there.

**Can it be taken back.** Nothing to take back.

### J3. Choose a size and be sure which one it is

**Where they are.** The product page, with two option rows: colour and size.

1. They press Black. Values no variant in stock has are greyed (`available: false`). The page can work out the rest
   from `variants` by itself: each option chosen narrows the list.
2. They press M. The page may ask the server instead →
   `GET /catalog/products/{slug}/variant?option=colour:black&option=size:m` → `{variant}` with its id, code, price and
   availability; or `{variant: null}`.
3. They press Add → the variant's `id` goes to the cart as `productUnitId` (12-buying).

**Result.** One exact unit is named. The server never swaps another for it.

**If, and else.**

| What is different                                                                                        | The answer                               | What the person sees                   | What they can do next                                                                           |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| only one of two options given, one given twice, a value nobody has, a combination the shop does not make | `200` `{variant: null}` for all four     | "not available"                        | choose again; the page cannot tell which reason from this answer, and should look in `variants` |
| the combination exists and is retired                                                                    | `200` `{variant: null}`                  | the same                               | choose another                                                                                  |
| the combination exists and is sold                                                                       | `200`, the variant, `availability: sold` | "sold out in M"                        | [the waitlist](back-in-stock-waitlist.md), by the variant's id                                  |
| more than three options, or a malformed one                                                              | `400` `REQUEST_VALIDATION`               | a page bug                             |                                                                                                 |
| the product has no variants                                                                              | `200` `{variant: null}`                  | the chooser should not have been drawn |                                                                                                 |
| the product is not there                                                                                 | `404`, as J2                             |                                        |                                                                                                 |

**What else changes.** Nothing. This operation is marked experimental, and reads the whole product page to answer:
it costs what J2 costs.

**Order and time.** Between the answer and the cart the last one may go; the cart refuses then.

**Can it be taken back.** Nothing to take back.

### J4. Arrive by brand

**Where they are.** A page of logos.

1. `GET /catalog/brands` → a page of `{slug, title, logo}`.
2. They press one → `GET /catalog/brands/{slug}` → the brand's own entry and a page of its products, in one answer;
   `page` and `pageSize` move through the products.
3. To filter inside the brand the page goes back to J1 with `brand=<the entry id in this answer>`.

**Result.** The brand's story above its products.

**If, and else.**

| What is different                   | The answer                                                   | What the person sees                                           | What they can do next                   |
| ----------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------- | --------------------------------------- |
| no brands                           | `200`, empty                                                 | an empty page                                                  |                                         |
| unknown slug, a draft brand         | `404`                                                        | not found                                                      | back to the list                        |
| a brand with no products            | `200`, `total: 0`                                            | the story alone                                                |                                         |
| a signed-in member of a price group | `200` at the visitor's price, members-only products left out | a price that differs from the grid                             | open the product: there it is their own |
| a reader of another language        | the brand looked up in English                               | `404` `content.locale_not_available` if it has no English page | **dead end**                            |
| another currency                    | not a parameter here                                         | the base currency                                              | go through J1                           |

**What else changes.** Nothing. The same minute in caches.

**Order and time.** As J1.

**Can it be taken back.** Nothing to take back.

### J5. Arrive by collection

**Where they are.** An edit chosen by the shop: "For the summer".

1. `GET /catalog/collections` → a page of `{slug, title, cover, excerpt}`.
2. `GET /catalog/collections/{slug}` → the collection's entry and a page of its products.

**Result.** The same shape as a brand page: one component draws both. The refusals and the limits are J4's, word
for word: the same lookup in English, the visitor's price, no currency and no members-only products.

**If, and else.** A product taken out of the collection while somebody pages through it shifts the rows, as in J1.
An unknown collection is an ordinary `404`: collections are announced and not withheld.

**What else changes, order and time, can it be taken back.** As J4.

## Seen as a product

1. **Found:** [src/routes/catalog/catalog.routes.ts:32] every catalogue answer is `public, max-age=60` while the
   price follows the session (group, price list) and so does what is visible (members-only products). Nothing in
   `Vary` names the session. A shared cache in front of the API may serve one customer's price, or a members-only
   product, to the next visitor. Read in the code; not reproduced.
2. **Found:** [src/repositories/catalog/product-query.repository.ts:144-151] the list has no language filter, so each
   translation of a product is its own card, and facet counts count it twice; and (F-257, fixed) the product page, the brand and
   the collection pages look the slug up in the instance's default language and no longer in `"en"`
   [src/controllers/catalog/catalog-public.controller.ts; src/services/catalog/catalog-read.service.ts]: a shop with no
   English has product pages. A card in a language other than the default still leads to `404`, because the list
   has no language filter.
3. **Fixed (F-148):** in another currency the buyer's list price, or the variant's own, is what is converted; the base
   price only when there is neither.
4. **Found:** [src/controllers/catalog/catalog-public.controller.ts:44] the facets are counted for a visitor even
   when the caller is signed in (`userId` is `null`), so a member's counts leave out products their grid shows. The
   scenario document's promise is that a count equals its list.
5. **Found:** [src/services/catalog/catalog-read.service.ts:237-243, :279-285] brand and collection pages pass no
   user, currency or language to the cards: a member pays one price on the grid and sees another on the brand page.
6. **Found:** [src/services/content/filters/catalog.filters.ts:230, :241, :268; src/repositories/catalog/product-query.repository.ts:187] the price filter, the price sort and `onSale` read the base price only: "under 50" is not the price on the card when a list, a
   campaign or another currency applies.
7. **Found:** [src/repositories/cart/reservation.repository.ts:107] a card and a variant say `in_stock` from availability alone, though a unit at or under its stop-sell
   threshold refuses the sale [src/repositories/cart/reservation.repository.ts:107]; and the product's `saleWindow`
   is open when any one unit's is, so a chosen size may be refused as closed under an open banner.
8. Search takes `%` and `_` as wildcards [src/services/content/filters/catalog.filters.ts:309]: typing `50%` finds
   more than it says.
9. `{variant: null}` has four meanings and one answer. A reason would let the page say "choose a size too".
10. A remembered currency the shop has since switched off breaks the whole shop for that visitor with a `404`. Decide
    whether to ignore it and say so instead.
11. Works well: the grid needs one call, the panel keeps its families when empty, the launch calendar cannot be read
    from the refusals, the server never substitutes a variant.
12. To decide: whether the collection and brand pages take `currency`, and whether a product page takes `locale`.

## Operations told here

| Operation                              | Journey | Scenario document                                                                  |
| -------------------------------------- | ------- | ---------------------------------------------------------------------------------- |
| `GET /catalog/products`                | J1      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_products.md)              |
| `GET /catalog/facets`                  | J1      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_facets.md)                |
| `GET /catalog/products/{slug}`         | J2      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_products_slug.md)         |
| `GET /catalog/products/{slug}/variant` | J3      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_products_slug_variant.md) |
| `GET /catalog/brands`                  | J4      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_brands.md)                |
| `GET /catalog/brands/{slug}`           | J4      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_brands_slug.md)           |
| `GET /catalog/collections`             | J5      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_collections.md)           |
| `GET /catalog/collections/{slug}`      | J5      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_collections_slug.md)      |
