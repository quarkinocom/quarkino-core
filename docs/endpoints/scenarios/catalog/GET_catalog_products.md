---
id: GET /catalog/products
auth: public
feature: "—"
test: test/endpoint/public/catalog.test.ts
dependsOn:
  - GET /catalog/facets
settings: []
i18n: n/a
notes: "The highest-traffic surface in the product. A price follows the caller's session and can never be asked for."
---

# GET /catalog/products — scenarios

- **Auth:** public
- **Depends on:** `GET /catalog/facets`
- **Test:** `test/endpoint/public/catalog.test.ts`

## An empty shelf is an answer

A filter combination matching nothing returns `200 { products: [], total: 0, page: 1, pageSize: 24 }`.
Never a 404. A 404 would tell a storefront that the _filter_ was wrong, and the storefront would then
show an error page for a perfectly ordinary "no black bags under two hundred euros" — which is the
most common thing a shopper does.

The paging metadata stays honest past the end of the results: page 99 of a one-product catalogue is
an empty array with `total: 1`. The total is of the filtered set, not of the page, so a client can
say "1 result, you are on page 99" rather than "0 results" when there is one.

## The price follows the caller, and cannot be asked for

The same product is a different number to a guest and to a member of a customer group with its own
price list. The group is resolved **from the session** — `request.authUserId`, and nothing else.

There is no `groupId`, `priceListId` or `customerGroup` parameter, and the query schema is closed, so
an attempt to name one is a 400 rather than a silently ignored value. That is the difference between
a rule and a habit: a caller cannot ask for somebody else's price because there is no way to spell
the request, not because a check refuses it.

`price.source` says which happened — `base` or `price_list` — so the two documented outcomes are
distinguishable in the payload rather than only in the number. The scenarios assert the member's
figure against the `EntryPrice` row rather than against a repeated literal: the number on the wire
has to be the number in the table.

## 🔴 What "unpublished" means here, and the fixture that looks like a leak

A draft is absent from the list, from the facet counts, from its brand's page, and 404s on its own
URL. Three surfaces, one rule, and the membership list is where a visibility filter is most often
written once and forgotten.

**Scheduling is `scheduledPublishAt` plus a sweep that flips `status` when the date falls due, not a
`publishedAt > now` predicate that reads filter out.** That matters because the obvious fixture for a
scheduled-visibility test — `status: "PUBLISHED"` with `publishedAt` set to tomorrow — is served in
full: it appears in the list, is counted in the facets, is listed under its brand and answers 200 on
detail.

That looks exactly like an embargo leak and it is not one. Every public predicate in this codebase
gates on `status`; `publishedAt` is not writable through any body schema; and `publishEntry` always
stamps `new Date()`. The state is unreachable through the API, so what the fixture demonstrates is a
property of a row only a test could write. The reasoning is in `_catalog-fixtures.ts` beside the
factory, because the next person will reach for the same fixture.

## 🔒 A signed-in caller's answer is never publicly cached (F-057)

A guest keeps the public directive and its validator. A caller who sends a credential gets
`Cache-Control: private, max-age=0, no-store`, because the entitlement filter makes the answer theirs
(members-only entries appear for a member), and a shared cache that stored it would serve it to the
next reader. Both answers carry `Vary: Cookie, Authorization`. Proved in
`test/endpoint/public/catalog.test.ts`.

| #   | Given / When                                                                                                                                                                          | Then                                                                                                                                                                                                        | Class        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | two published products                                                                                                                                                                | 200; brand, price and availability on each card                                                                                                                                                             | happy        |
| S2  | 🔴 three filter combinations matching nothing                                                                                                                                         | 200 with an empty list and honest paging, never 404 — AC 1                                                                                                                                                  | list         |
| S3  | a page past the end                                                                                                                                                                   | empty, and `total` still reports the filtered set                                                                                                                                                           | list         |
| S2a | the product type naming a text and a reference field in `config.card.fields`; before it names any                                                                                     | `fields` on each card holds the two by key, the reference as `{id, type, slug, title}` and null once its entry is unpublished, null where the product holds none; `{}` before                               | `happy`      |
| S2b | 🔒 the card naming a field with a read permission and one gated to members                                                                                                            | neither reaches a card, and neither value appears in the body                                                                                                                                               | `happy`      |
| S3a | `search` in Arabic letters for a Persian title, with ZWNJ, without its space, in Persian and Arabic-Indic digits; a reference without its hyphen                                      | each finds the product, and only it                                                                                                                                                                         | `happy`      |
| S3b | `search=50%`, `%`, `_`, `%%`                                                                                                                                                          | `50%` finds the product saying 50 and not another; a query of punctuation alone matches nothing, with 200                                                                                                   | `validation` |
| S3c | `search` of one or two letters (`L`, `كي` for a Persian title)                                                                                                                        | each finds its product, folded as a long query is, read without the trigram index (`catalog-sort-plan.test.ts`)                                                                                             | `happy`      |
| S3d | a one-letter `search` on a catalogue the planner estimates at 60 000 entries; a three-letter one on the same                                                                          | the one-letter query is a 400 `content.filter_surface_too_large` naming the 50 000 cap; the three-letter one is answered                                                                                    | `validation` |
| S3e | `ids` naming three products in an order of the caller's, one of them twice, one a draft, one no product at all                                                                        | the published ones, in the order given, each once; the draft and the unknown id absent and not counted in `total`                                                                                           | `happy`      |
| S3f | `ids` with `sort`; `ids=` empty; 101 ids                                                                                                                                              | 400 `content.filter_ids_take_no_sort` naming `sort`; 400 `list.id_set_empty`; 400 `list.id_set_too_large`                                                                                                   | `validation` |
| S3g | four products by launch time: sold, in stock, without availability, in stock; read plain, `inStockFirst=true`, with `sort=price_asc`, and `inStockFirst=false`                        | the two in stock first, each part in the sort's order, the one without availability with the rest; plain and `false` are the sort alone                                                                     | `happy`      |
| S3h | `inStockFirst=true` beside `ids`; `inStockFirst` on `/catalog/facets`                                                                                                                 | 400 `content.filter_ids_take_no_sort` naming `inStockFirst`; 400 on the facets, which do not take it                                                                                                        | `validation` |
| S4  | an unknown sort, `page=0`, `pageSize=101`, an unknown field                                                                                                                           | 400 `REQUEST_VALIDATION`, each naming its field                                                                                                                                                             | validation   |
| S5  | an attribute filter, both price sorts, a price floor                                                                                                                                  | exactly what each says                                                                                                                                                                                      | list         |
| S6  | 🔴 a draft beside a published sibling                                                                                                                                                 | only the published one, and `total` is 1 — AC 4                                                                                                                                                             | happy        |
| S7  | 🔴 a product scheduled for a future launch                                                                                                                                            | absent, and the fixture is asserted to really be a scheduled row — AC 4                                                                                                                                     | happy        |
| S8  | 🔴 a guest and a price-list member reading the same product                                                                                                                           | two prices, asserted against the `EntryPrice` row, with `source` distinguishing them — AC 3                                                                                                                 | happy        |
| S9  | 🔴 a caller naming a group or a price list in the query                                                                                                                               | 400 — the group cannot be asked for                                                                                                                                                                         | validation   |
| S10 | any public card                                                                                                                                                                       | no credentials, no `visibleToRoleIds`, no `scheduledPublishAt`                                                                                                                                              | pii          |
| S30 | 🔴 a `grape` field no code names, marked `facet: true` on the product type                                                                                                            | it filters (`attribute=grape:syrah`; two values of it widen) and is counted under `attributes` with its option labels — #1286 AC 1                                                                          | happy        |
| S31 | `attribute` naming an unmarked field; the retired `color`, `material`, `condition`; `attribute=color`                                                                                 | 400 each: the unknown field named, the retired parameters refused as unknown on both routes, the malformed one at `attribute.0`                                                                             | validation   |
| S32 | 🔒 the colour field given a read permission                                                                                                                                           | not a filter (400) and not a facet, and the value appears nowhere in the facets                                                                                                                             | pii          |
| S33 | 🔒 entries in early access, behind an entitlement, after a lapsed member's term, of another organisation's members and for a role; a guest, an outsider, three kinds of member (#336) | the grid and its `total`, in three orders, are exactly what the product pages open                                                                                                                          | pii          |
| V6  | a product whose variants are sold at two prices; one whose variants share a price; one without variants                                                                               | the first card carries `priceRange` with the lowest and highest; the other two carry no such key                                                                                                            | `happy`      |
| V7  | a page of products, with and without variants                                                                                                                                         | the same number of reads: one for the page's variants and one for its prices, whatever the page holds                                                                                                       | `happy`      |
| V12 | a product with sizes S, M and L, M retired, L at its own price; a product without variants                                                                                            | the card's `variants` equal the page's, in its order, without M; the other card has `variants: []`                                                                                                          | `happy`      |
| V14 | a product with one size cheaper than the rest; one whose sizes share a price; one without variants                                                                                    | the first: `priceFrom` the cheaper size, `pricesVary: true`, `price` unchanged; the second: `priceFrom` the shared price, `pricesVary: false`; the third: `priceFrom` equal to `price`, `pricesVary: false` | `happy`      |
| V13 | a card's variant id sent to `POST /cart/lines` with no read of the product                                                                                                            | 201, and the cart row names that unit                                                                                                                                                                       | `happy`      |
| V8  | 🔒 the same URL as a guest, then signed in (F-057)                                                                                                                                    | guest: the public directive; signed in: `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both                                                                                               | `happy`      |

**Not applicable:** `round-trip` (read-only), `unauth` and `forbidden` (public by design — a session
changes the price and never the visibility), `notfound` (takes no id; an empty filter is S2),
`conflict`, `ownership` (nothing here belongs to a caller), `feature-gate`, `locale` (the catalogue
is served in one locale on this route; per-locale content is `content-read`'s), `ratelimit` (app
default).

## A card's price range (M79 T79.6)

A card states one price, the product's. Where a product's variants are sold at different prices the
card also carries `priceRange`, in minor units of `price.currency`, so a storefront can say "from".
The key is absent where there is one price. V6 and V7 are held by `test/endpoint/public/product-variants.test.ts`.

Two keys say the same thing without making the screen compare: `priceFrom`, always present, is the price to say
"from", the cheapest of the variants on sale priced for this reader as `price` is (or the product's own price where it
has no priced variant, null where nothing is priced), and `pricesVary` is true exactly when `priceRange` is present.
They come out of the same priced list as the range, so the three cannot disagree, and cost no read. A product sold by
weight, its 250 g and 1 kg units at their own prices, shows "from" the cheapest while `price` stays the product's own.
V14 holds it.

## A card's variants (#248)

A card also carries `variants`, always: the product's variants on sale, key for key as its page lists them, and an
empty list for a product sold by its own id. `id` is the `productUnitId` the cart takes, so a list can add a size
without a read of the product. They are the variants and prices the card's range was already computed from, so the
page costs no read more (V7 holds). The page's `options`, with their labels and pictures, are not on the card: they
cost the type's fields and translations, and a card that shows chips reads them from the type once, not per card.
A card has at most 100 variants (`maxItems`): a product has no more on sale at once, and creations of one product run
one at a time so two at the boundary cannot pass it (`test/integration/variant-limit.test.ts`).
V12 and V13 are held by `test/endpoint/public/product-variants.test.ts`; `GET /catalog/brands/{slug}` and
`GET /catalog/collections/{slug}` serve the
same cards.

## A variant option as a facet (M79 IDEA-79.1, #1346)

A field may be both a variant option and a facet. A product sold by variant keeps an option's value
on its variants, so it is matched, and counted, there: when **one** variant on sale and **in stock**
has every chosen option. In stock, because this is the one place a card cannot say it: a product's
own availability is the best of its variants, and reads `in_stock` while the size asked for is gone.
A product without variants is matched on its own document, as on any facet field; one with variants
never is, whatever an operator left in the field. A count is the list's total for that value, under
whatever else is chosen. Held in `test/endpoint/public/product-variants.test.ts`.

| #   | Given / When                                                               | Then                                                                   | Class |
| --- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----- |
| F1  | a shirt: S and L in stock, M with none; then L retired                     | `size:s` and `size:l` list it, `size:m` does not; retired, `size:l` no | happy |
| F2  | a coat in black M and red L; `size:m` with `colour:red`                    | nothing: two options are one variant's                                 | happy |
| F3  | a one-off whose document says M; a shirt whose document says M, M sold out | `size:m` lists the one-off alone                                       | happy |
| F4  | the three together; the counts, alone and under `colour:red` and `size:l`  | each count equals the list's total for that value                      | happy |
| F5  | a facet that is not an option, on a product with variants                  | read from the document, beside the option read from the variants       | happy |

## By category (#64)

`category` is a term's slug and matches the term or anything below it: a shop files a bag under "Totes" and links
"Bags" in its menu. The vocabularies are the ones that may classify products, so nothing has to be set up; a flat one
is tags and is not read. A category counts only while its whole chain is active. An unknown one is an empty list
rather than a `404`, since a menu link outlives the category it named. Held in
`test/endpoint/public/catalog-categories.test.ts`.

| #   | Given / When                                                                                     | Then                                                               | Class        |
| --- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------ |
| K1  | a product in a category, one two levels below it, one in two of them                             | each once, from every level above; two categories are either       | `happy`      |
| K2  | an unknown slug, alone and beside a known one                                                    | an empty list; the known one's products                            | `happy`      |
| K3  | a category retired above another                                                                 | neither matches, and the parent no longer finds what is under them | `happy`      |
| K4  | a flat, a retired and a non-product vocabulary                                                   | their terms match nothing                                          | `happy`      |
| K5  | a vocabulary named only by a field the public may not read                                       | matches nothing: the filter would tell the withheld value          | `pii`        |
| K11 | a vocabulary that does not list `product`, before and after a field of the product type names it | nothing; then the products filed under it                          | `happy`      |
| K6  | twenty-one categories                                                                            | 400                                                                | `validation` |

## The best-selling and popular sorts (#65)

The worker works both out hourly into columns of the product's row, and each sort has an index of its own, so a page
costs what the other sorts cost and never reads an order. Held in
`test/endpoint/public/catalog-sales-sorts.test.ts` and, for the indexes, `test/performance/catalog-sort-plan.test.ts`.

| #   | Given / When                                                                                            | Then                                                                    | Class    |
| --- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------- |
| B1  | six products, four with sales, two of them equal, read whole and in pages of two                        | most units first, equal and unsold ones newest first, each product once | `list`   |
| B2  | orders unpaid, too old, cancelled and refunded whole; a return with two units accepted, another refused | only what was paid for and kept counts                                  | `happy`  |
| B3  | the window set to 7 days                                                                                | a sale of 20 days ago stops counting                                    | `happy`  |
| B4  | a sale on the Persian page and one on the English one                                                   | both count for both                                                     | `locale` |
| P1  | favourites, reviews, a pending review, favourites of closed accounts                                    | favourites first, then the public average, then the newest              | `list`   |
| P2  | reviews that the shop does not show                                                                     | they do not order it                                                    | `pii`    |
