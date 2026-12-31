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
  product type's fields: a `SELECT` field with `facet: true`, active and publicly readable. The categories are the
  active terms of every active, hierarchical vocabulary that one of the product type's own `TAXONOMY` fields names, or
  that may classify products (`contentTypeKeys` empty, or with `product` in it); a flat vocabulary is tags and is none.
- **Settings.** `pricing_enabled` off removes every price. `campaigns_enabled` off leaves the price before any
  campaign. The instance's default currency, or the sale rule's main one, is what is shown to a person who asked
  for none. `reports_timezone` decides when a sale window's day begins.
  `best_selling_window_days` (90, from 1 to 365) is how far back the `best_selling` sort counts.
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
   most) and `currency` if the visitor once chose one. Back come cards: title, slug, brand, price, picture (each size with its own address, in `image.variants`),
   availability, the `featured` and `bestSeller` marks, and `total`. The grid draws from a card alone; no second
   call is needed per product.
2. Beside it → `GET /catalog/facets` with the same filters. Back come three families: `brand`, `availability` and
   `attributes`, each option with a count. A family with nothing in it is present and empty, so the panel keeps its
   shape. Labels are in the reader's language; the values are the same in every language and are what is sent back.
   Beside them come `collections`, the published collections the matching products are in, each `{id, slug, title,
count}` with `id` what `collectionId` takes, and `total`, the products every filter matches: the same number the
   grid's `total` says. And `categories`, the menu: a flat tree of `{id, slug, name, taxonomyKey, parentId, depth,
count}`, each category before those below it, in the operator's order. A category's count holds the products of every
   category below it, each product once; one with nothing this visitor may open is left out.
3. They open a category from the menu → `category=<its slug>` on both calls. The grid holds what is filed under it
   or under any category below it. Several (`category=bags&category=shoes`) are any of them, twenty at most. A slug
   that is unknown, or that is retired or stands under a retired one, matches nothing: alone it is an empty grid with
   `200`, never an error. Where two vocabularies use one slug, it is both.
4. They tick Black, then Blue → `attribute=colour:black&attribute=colour:blue`. Two values of one key widen
   (black **or** blue); a second key narrows (**and** size M). Both calls go out again together: the counts must
   narrow with the grid. By default every count is over all the filters, so once Black is ticked Blue's count is
   the products that are both. A panel that lets a person tick several values of one group asks
   `facetMode=disjunctive`: each group's counts then ignore that group's own filter and keep the others, so Blue
   still says how many blue products there are under the rest of the filters.
5. They choose a brand (the brand's entry id, not its slug), a price band, "on sale", "in stock", or type in the
   search box → `brand`, `priceMin`/`priceMax`, `onSale`, `availability`, `search`. The search reads title,
   reference and tagline, and any part of a word. Both sides are compared folded: Arabic and Persian letters typed
   for one another (ي and ی, ك and ک, ة and ه), Persian and Arabic-Indic digits as ASCII, marks dropped, and spaces,
   ZWNJ and punctuation removed, so `کیف‌چرمی`, `كيف چرمي` and `کیفچرمی` find the same products and `٥٠٠` finds
   `500`. A query of one or two letters is a real search and is answered, folded the same way; it is read without
   the trigram index, which holds nothing for it, and so carries the unindexed bound: on a catalogue of more than
   50 000 entries it is a `400 content.filter_surface_too_large` naming `search`, and the page asks for one more
   letter. While they type, the box asks → `GET /catalog/suggest?q=<typed>&limit=5` and opens a dropdown: the
   collections and the brands whose name holds it (`id`, `slug`, `title`, by title) and the newest products whose
   title holds it, as the grid's cards. Titles only, folded as the grid's search folds: a word in a product's
   tagline is found when they press enter, not suggested. `total` is what the grid will
   say on enter ("all 24 results"), so it may be more than the titles shown. One or two letters carry the grid's bound. A collection
   or brand only some people may read is never offered.
6. They sort → `sort=newest|price_asc|price_desc|featured|best_selling|popular`, and page → `page=2`.
   `best_selling` is the units sold in paid orders over the last `best_selling_window_days` (90 unless the shop says
   otherwise), less what came back: a cancelled order, one refunded whole and the units a return accepted count for
   nothing. `popular` is how many people keep the product as a favourite, then its average review where the shop
   shows reviews. Equal products, those with no sales among them, are newest first, so no page repeats or skips
   one. Both are worked out by the worker once an hour (`product-rankings`,
   `src/repositories/catalog/product-ranking.repository.ts`), so a sale moves the order within the hour; and the
   `bestSeller` mark on a card is another thing, the operator's own tick on the product, which neither sort reads. "What I can buy first" →
   `inStockFirst=true` beside any sort: the products whose `availability` is `in_stock` come first, then the rest,
   each part in the sort's order. A product with no availability is with the rest. Without it the order is the
   sort's alone.
7. A row of chosen products (a saved list, the products an article names, what was looked at last) →
   `GET /catalog/products?ids=<id>,<id>,…`, at most 100 product entry ids. The cards come back in the order the ids
   were given, each once, read and priced as on the grid. An id that names no published product this person may
   see is absent rather than refused, and `total` counts only what came back. The order is the ids', so `sort`
   or `inStockFirst` beside them is a `400 content.filter_ids_take_no_sort` naming the one given; the other filters
   still narrow, and the page size still pages.

**What each price on a card says.** The resolver takes the first of these that exists
[src/services/catalog/price-resolver.ts]:

| Order | Where the number is from                                                                                                                                                                    | `source`                                                                                                      | What the screen should show                                  |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 1     | the person's price lists (their group's, then the ones for everybody), in priority order, in the currency asked for: the first that prices the item                                         | `price_list`, with `priceListId` of the list that won                                                         | the price                                                    |
| 2     | the price typed for the product in that currency                                                                                                                                            | `authored`                                                                                                    | the price                                                    |
| 3     | the base currency's, converted at the latest rate in force: first the person's price lists in that currency, in priority order, then the price typed for the product or for the chosen size | `converted`, `approximate: true`, `rateUsedAt`, `transactionCurrency`, and `priceListId` where a list gave it | "about", and what will really be charged                     |
| 4     | the product's base price, converted at the latest rate in force                                                                                                                             | `converted`, `approximate: true`, `rateUsedAt`, `transactionCurrency`                                         | "about", and what will really be charged                     |
| 5     | the base price as it stands, because there is no rate                                                                                                                                       | `base`                                                                                                        | the price in the base currency, though another was asked for |
| 6     | nothing                                                                                                                                                                                     | no price                                                                                                      | no price and no buy button                                   |

A campaign then changes the figure and names itself in the reader's language. A product whose variants differ has
`priceRange` as well, and `pricesVary: true`. Every card carries `priceFrom`, the figure to say "from": the cheapest of
its variants on sale, or its own price without variants. A product sold by weight is drawn "from" it. Every card
carries `fields`, the fields the product type names for its cards (`config.card.fields`, set on the type's screen),
each under its key: a selling unit, a badge, a reference shown as its published entry's `{id, type, slug, title}`.
A field with a read permission or a members-only gate is never one of them; `{}` where the type names none. Every card carries `variants`, the same list the product's page has (`id`, `code`, `options`,
`price`, `availability`, `maxPerOrder`, the most one order may take of it or null, and its own `saleWindow`), empty for a product without variants: a grid can show the sizes and put one in the basket
with `POST /cart/lines {productId, productUnitId: variants[n].id}` without opening the product. Option labels are
the page's alone. A product without variants whose shop capped it says `maxPerOrder` on its page, and nothing when uncapped. A unit's own typed price beats its product's. A group may be shown prices without tax
(`displayMode: EXCLUSIVE`); the card says which.

**Result.** The grid shows published products of this shop that this person may see. Nothing is recorded by these
two calls.

**If, and else.**

| What is different                                                                        | The answer                                                                        | What the person sees                                   | What they can do next                                                               |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Nothing matches                                                                          | `200`, `total: 0`, every facet family empty                                       | an empty grid                                          | clear a filter; the panel is still there                                            |
| `attribute=colour` with no value                                                         | `400` `content.filter_attribute_malformed`                                        | the page's own error                                   | a bad link: drop the filter and go on                                               |
| an attribute the type does not filter by, or an old bookmark after the field was removed | `400` `content.filter_unknown_field`                                              | the whole grid fails                                   | the page should drop the parameter and ask again, or a saved link is a **dead end** |
| more than twenty attributes                                                              | `400` `content.filter_too_many`                                                   | an error                                               | untick some                                                                         |
| a filter that has no index, on a shop of more than about 50,000 rows                     | `400` `content.filter_surface_too_large`, naming the filter                       | an error                                               | use another filter [src/services/content/filters/registry.ts]                       |
| `pageSize=101`, `page=0`, an unknown sort or parameter                                   | `400` `REQUEST_VALIDATION`                                                        | a bug in the page                                      |                                                                                     |
| page beyond the last                                                                     | `200`, no products, the real `total`                                              | an empty page                                          | back to page 1                                                                      |
| a currency the shop does not have, or has switched off                                   | `404` `currency.not_found`                                                        | the grid fails because of a remembered choice          | forget the choice and ask without it                                                |
| the pricing feature is off                                                               | `200`, no `price` on any card                                                     | a catalogue without prices                             |                                                                                     |
| the session ran out between two pages                                                    | `200` as a visitor                                                                | prices change under them, members-only products vanish | sign in                                                                             |
| a product in early access, sold to another organisation's members, or limited to a role  | `200` without it, in the grid, the facets, the suggestions and every total (#336) | nothing, as on its own page, which is a `404`          | wait for its date                                                                   |
| lost network                                                                             | nothing changed                                                                   |                                                        | ask again; safe any number of times                                                 |
| a right-to-left language                                                                 | labels translated, amounts are integers in minor units                            | the page lays out and formats                          |                                                                                     |

**What else changes.** Nothing is written. A visitor's answer says `Cache-Control: public, max-age=60`; a signed-in
caller's says `private, max-age=0, no-store`, because it holds their own prices and members-only products. Every
answer carries `Vary: Cookie, Authorization` beside the language and the storefront key
[src/routes/catalog/catalog.routes.ts, src/utils/vary.ts `setReaderCacheControl`]. The facet counts are counted for
the same reader as the grid, and kept for 60 seconds under a key of the filters, the entitlements, the storefront and
the language.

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
   (each with `id`, `code`, `options`, `price`, `availability` and its own `saleWindow`: draw a size whose window is not
   `open` as closed, with its day, before it is chosen; an option value is `available` only where a variant with it is in
   stock and in season). A product without variants has neither key. `priceFrom` and `pricesVary` are the card's, for
   "from 80": absent, both, where nothing is priced. The search-engine data (`seo.jsonLd`) states the addresses the
   sitemap does, calls the first step of the trail "Home" in the reader's language, and tells a price in tomans in
   rials (`IRR`, ten times the amount), since a toman has no ISO 4217 code; `price` stays in tomans. It states an offer only where a price was resolved: a
   list of entries (`GET /content/{typeKey}`) states none. Where nobody wrote
   a description, `seo.metaDescription` is a text field of more than one word, never a stock code or a choice's value such as
   `in_stock`; with none, the site's default.
2. The page draws one price and one button, or a chooser, from this single answer. `saleWindow` says whether the
   product may be bought today: `{open: true}`, or `{open: false}` with `reason` `not_yet` or `ended` and the day.

**Result.** The person knows what it is, what it costs them, and whether it can be had.

**If, and else.**

| What is different                                                         | The answer                                                   | What the person sees                       | What they can do next                                                                         |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| never existed, a draft, scheduled for later, deleted, another shop's      | `404` `content.not_found`, the same bytes for all            | not found                                  | back to the grid; nothing betrays a launch to come                                            |
| exists, but not in the instance's default language, which the route reads | `404` `content.locale_not_available` with `availableLocales` | "not in this language"                     | the page cannot offer the other one through this route: **dead end**, see _Seen as a product_ |
| members only, the gate shows a teaser                                     | `200` with the teaser and what opens it                      | a taste and a way in                       | sign in, join                                                                                 |
| members only, no teaser                                                   | `404` `content.not_found`                                    | not found                                  | a member who forgot to sign in is told nothing                                                |
| sold out                                                                  | `200`, `availability: sold`                                  | no button                                  | [the waitlist](back-in-stock-waitlist.md)                                                     |
| held by somebody else                                                     | `200`, `reserved`                                            | "reserved"                                 | wait, or ask to be told                                                                       |
| before or after its sale window                                           | `200`, `saleWindow.open: false`                              | the day it opens or the day it ended       | come back; buying is refused in the cart                                                      |
| no price in any currency                                                  | `200` without `price`                                        | no price                                   | ask the shop                                                                                  |
| unknown currency                                                          | `404` `currency.not_found`                                   | the same `404` status as a missing product | the page must read the key to tell them apart                                                 |
| the product's variants were all retired                                   | `200`, `sold`, no `options`                                  | sold out                                   | nothing: a product page waitlist is refused too                                               |

**What else changes.** Nothing by this call. Counting the visit is another operation.

**Order and time.** A visitor's page is a photograph, up to 60 seconds old in a shared cache; a signed-in
caller's is never stored. The cart decides again: price, availability,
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

1. `GET /catalog/brands` → a page of `{id, slug, title, logo}`. `id` is the brand's entry id, which `brand=` takes.
2. They press one → `GET /catalog/brands/{slug}`, with `currency` if chosen → the brand's own entry and a page of its
   products, in one answer, priced for this person as the grid is; `page` and `pageSize` move through the products.
3. To filter inside the brand the page goes back to J1 with `brand=<the entry id in this answer>`.

**Result.** The brand's story above its products.

**If, and else.**

| What is different                                       | The answer                                                         | What the person sees        | What they can do next                     |
| ------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------- | ----------------------------------------- |
| no brands                                               | `200`, empty                                                       | an empty page               |                                           |
| unknown slug, a draft brand                             | `404`                                                              | not found                   | back to the list                          |
| a brand with no products                                | `200`, `total: 0`                                                  | the story alone             |                                           |
| a signed-in member of a price group                     | `200` at their own price, their members-only products listed       | the same prices as the grid |                                           |
| a brand with no page in the instance's default language | `404` `content.locale_not_available`                               | not found in this language  | **dead end**: the route takes no `locale` |
| another currency                                        | `currency`, as in J1; an unknown one is `404` `currency.not_found` | the prices in that currency |                                           |

**What else changes.** Nothing. A visitor's answer is `public, max-age=60`, a signed-in caller's `private, no-store`
[src/routes/catalog/catalog-collections.routes.ts].

**Order and time.** As J1.

**Can it be taken back.** Nothing to take back.

### J5. Arrive by collection

**Where they are.** An edit chosen by the shop: "For the summer".

1. `GET /catalog/collections` → a page of `{id, slug, title, cover, excerpt, parentId}`, `cover` in every size; `parentId` is the `id` of
   the collection it is filed under, null at the root or where visitors may not read the parent. A shop that keeps its
   tree in a field of its own reads that field on the collection instead.
2. `GET /catalog/collections/{slug}`, with `currency` if chosen → the collection's entry and a page of its products.
   For a collection page with filters and a sort, the page goes to J1 with `collectionId=<id from the list>` instead.

**Result.** The same shape as a brand page: one component draws both. The refusals and the limits are J4's, word
for word: the lookup in the instance's default language, and cards priced for this person in the currency asked for.

**If, and else.** A product taken out of the collection while somebody pages through it shifts the rows, as in J1.
An unknown collection is an ordinary `404`: collections are announced and not withheld.

**What else changes, order and time, can it be taken back.** As J4.

## Seen as a product

1. **Fixed (F-057):** a signed-in caller's catalogue answer is `private, max-age=0, no-store` and a visitor's
   `public, max-age=60`, with `Vary: Cookie, Authorization` on both, so no shared cache serves one customer's price or
   members-only product to the next (`src/routes/catalog/catalog.routes.ts`,
   `src/routes/catalog/catalog-collections.routes.ts`, `setReaderCacheControl` in `src/utils/vary.ts`).
2. **Fixed (#356):** a product with translations is one card, counted once: the grid, the facets, the brands, the
   collections and the search box list the row in the instance's default language, which is the one a product, brand
   or collection page opens. A product written only in another language is on none of them, as its page is a `404`.
   `ids` names rows and still answers each in its own language (`buildWhere` in
   `src/repositories/catalog/product-query.repository.ts`).
3. **Fixed (F-257):** the product page, the variant read, and the brand and collection pages look the slug up in the
   instance's default language and no longer in `"en"`, so a shop with no English has product pages
   (`localeOrDefault` in `src/services/content/content-read.service.ts`).
4. **Fixed (F-148, #256):** in another currency the person's lists in the base currency are found after those in the
   asked one, and their price is converted; then the product's or the variant's own price typed in the base currency,
   then the base price (`buildPriceContext` in `src/services/catalog/price.service.ts`, `resolveBeforeCampaigns` in
   `src/services/catalog/price-resolver.ts`). A price typed for the product in the asked currency still comes before a
   converted list price.
5. **Fixed (F-455):** the facets are counted for the signed-in caller, as the grid is listed, so a member's counts
   include the members-only products their grid shows (`getFacets` in
   `src/controllers/catalog/catalog-public.controller.ts`).
6. **Fixed (F-456):** brand and collection pages price their cards for the signed-in caller (price list, language)
   and take the grid's optional `currency` (`getBrand`, `getCollection` in
   `src/services/catalog/catalog-read.service.ts`).
7. **Found (F-457):** [src/services/content/filters/catalog.filters.ts:231, :242, :269;
   src/repositories/catalog/product-query.repository.ts `SORTS`] the price filter, the price sort and `onSale` read
   the base price only: "under 50" is not the price on the card when a list, a campaign or another currency applies.
   Left on purpose for now: the effective price needs a precomputed price table, and the item is deferred past 1.0
   (`docs/api-versioning.md`, "the waitlist, the shop pages and currencies"; `docs/STATUS.md`).
8. **Fixed (F-458):** a unit at or under its stop-sell threshold now reads `sold` on a card, a variant and the
   product, and the size filter and its facet leave it out (`unitOnOfferSql` and `offeredAvailability` in
   `src/utils/unit-on-offer-sql.ts`, `src/services/catalog/variant-read.ts`). The product's `saleWindow`
   is open when any one unit's is, on purpose, and each variant now carries its own (#266): on the product's page, on
   a card and in the answer of the variant read. The basket asks the chosen variant's dates, which it did not: it took
   a closed size under an open product. (`variantSaleWindow` in `src/services/catalog/variant-read.ts`, `assertOnSale`
   in `src/services/cart/cart.service.ts`.)
9. **Fixed:** search no longer takes `%` and `_` as wildcards. Both sides are normalised by `text_search_normalise`
   (migration `20270128100000_text_search_normalise`), which drops punctuation, so `50%` finds what says 50 and a
   query of nothing but punctuation finds nothing (`search` in `src/services/content/filters/catalog.filters.ts`).
10. `{variant: null}` has four meanings and one answer. A reason would let the page say "choose a size too".
11. A remembered currency the shop has since switched off breaks the whole shop for that visitor with a `404`. Decide
    whether to ignore it and say so instead.
12. Works well: the grid needs one call, the panel keeps its families when empty, the launch calendar cannot be read
    from the refusals, the server never substitutes a variant.
13. To decide: whether a product page, a brand page and a collection page take `locale`.

## Operations told here

| Operation                              | Journey | Scenario document                                                                  |
| -------------------------------------- | ------- | ---------------------------------------------------------------------------------- |
| `GET /catalog/products`                | J1      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_products.md)              |
| `GET /catalog/facets`                  | J1      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_facets.md)                |
| `GET /catalog/suggest`                 | J1      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_suggest.md)               |
| `GET /catalog/products/{slug}`         | J2      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_products_slug.md)         |
| `GET /catalog/products/{slug}/variant` | J3      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_products_slug_variant.md) |
| `GET /catalog/brands`                  | J4      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_brands.md)                |
| `GET /catalog/brands/{slug}`           | J4      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_brands_slug.md)           |
| `GET /catalog/collections`             | J5      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_collections.md)           |
| `GET /catalog/collections/{slug}`      | J5      | [scenario](../../endpoints/scenarios/catalog/GET_catalog_collections_slug.md)      |
