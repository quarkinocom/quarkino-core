---
id: GET /catalog/products/{slug}
auth: public
feature: "—"
test: test/endpoint/public/catalog.test.ts
dependsOn:
  - GET /catalog/products
settings: []
i18n: n/a
notes: "🔴 An unpublished slug answers byte-identically to one that never existed — the whole value of an embargo."
---

# GET /catalog/products/{slug} — scenarios

- **Auth:** public
- **Depends on:** `GET /catalog/products`
- **Test:** `test/endpoint/public/catalog.test.ts`

## The 404 for a real-but-unpublished slug is the interesting one

A draft product and a slug that was never used both answer 404, and the bodies are compared to each
other rather than each checked against `404`.

The reason matters most to a catalogue that launches by date. Slugs are guessable — a brand's next release has a name
before it has a page — and a scraper that could tell "this slug exists but is not launched" from
"this slug is nothing" would have a working launch calendar. The embargo is the product, and a
different message would sell it.

## The price follows the caller here too

Same rule as the list, and asserted separately because it is a different code path:
`getPublishedEntry` rather than `listProductCards`. A price that followed the session on the list and
not on the detail would show a member one number on the shelf and another on the page, which is worse
than showing them the guest price throughout.

## Scheduling, and the fixture that looks like a leak

Read the note in `GET /catalog/products`'s document, or the comment on `scheduledProduct` in
`_catalog-fixtures.ts`. In short: a scheduled product is a **DRAFT** carrying `scheduledPublishAt`,
and it is correctly invisible. The obvious fixture — `PUBLISHED` with a future `publishedAt` — is
served in full, and is a state no code path in the product can produce.

## 🔒 A signed-in caller's answer is never publicly cached (F-057)

A guest keeps the public directive and its validator. A caller who sends a credential gets
`Cache-Control: private, max-age=0, no-store`, because the entitlement filter makes the answer theirs
(members-only entries appear for a member), and a shared cache that stored it would serve it to the
next reader. Both answers carry `Vary: Cookie, Authorization`. Proved in
`test/endpoint/public/catalog.test.ts`.

| #   | Given / When                                                                        | Then                                                                                                                                                           | Class    |
| --- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| S16 | a published product                                                                 | 200 with the full detail and its resolved price                                                                                                                | happy    |
| S17 | 🔴 a draft, and a product scheduled for a future launch                             | 404 both, in the standard envelope — AC 4                                                                                                                      | notfound |
| S18 | 🔴 an unpublished slug against one that never existed                               | **byte-identical** bodies — no launch calendar for a scraper                                                                                                   | notfound |
| S19 | 🔴 a guest and a price-list member                                                  | the two documented prices, `source` distinguishing them — AC 3                                                                                                 | happy    |
| S20 | any public detail                                                                   | no credentials, no `visibleToRoleIds`                                                                                                                          | pii      |
| V1  | three variants, one of them retired, one with its own price                         | `variants` holds the two on sale, each with `id`, `code`, `options`, its own `price` and `availability`; the retired one's id and code are nowhere in the body | `happy`  |
| V2  | size M with nothing in stock, S and L in stock                                      | `options` marks M `available: false` and the others `true`                                                                                                     | `happy`  |
| V3  | a Persian reader                                                                    | the option's label and each value's label are Persian where translated, the stored label otherwise; the values are unchanged                                   | `happy`  |
| V4  | a product without variants                                                          | neither `options` nor `variants` is a key of the body; JSON-LD is a `Product` with one offer                                                                   | `happy`  |
| V5  | a product with variants                                                             | JSON-LD is a `ProductGroup` with `variesBy` and one `hasVariant` product per variant, each with its code, option and offer                                     | `happy`  |
| V8  | two images set on size L (#1347)                                                    | L's value carries them under `images`, in the operator's order, the other values `[]`; the content read agrees; the L variant's JSON-LD `image` is their URLs  | `happy`  |
| V9  | one of them deleted from the library                                                | the value carries the one that remains, never an id that resolves to nothing                                                                                   | `happy`  |
| V10 | images on one value, then on every value                                            | the page costs the same reads either way: no read per variant or per value                                                                                     | `happy`  |
| V11 | 🔒 the same URL as a guest, then signed in (F-057)                                  | guest: the public directive; signed in: `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both                                                  | `happy`  |
| V14 | variants at two prices, at one, and no variants                                     | `priceFrom` and `pricesVary` equal the product's card's                                                                                                        | `happy`  |
| J1  | 🔴 products and collections with path patterns (`product-jsonld.test.ts`, J1 to J6) | `url`, the offers' and each trail step's are the addresses `/seo/sitemap` lists                                                                                | `happy`  |
| J2  | 🔴 a declared path; a collection composed under its parent                          | each stated as it is                                                                                                                                           | `happy`  |
| J3  | an English and a Persian reader                                                     | the trail's first step in their language                                                                                                                       | `locale` |
| J4  | 🔴 a price in `IRT`                                                                 | the offer says `IRR` and ten times the amount; `price` still says `IRT`                                                                                        | `happy`  |
| J5  | 🔴 a product with no description, whose only strings are choices                    | `metaDescription` null, or the site's default; a text field is taken where there is one                                                                        | `happy`  |
| J6  | 🔴 the same product in `GET /content/product`, which resolves no price              | no `offers` there; the page has one                                                                                                                            | `happy`  |

**Not applicable:** `round-trip` (read-only), `unauth` and `forbidden` (public — a session changes the
price, never the visibility), `validation` (the only input is a slug, and an unmatched one is S17's
404 rather than a malformed input), `conflict`, `ownership`, `list`, `feature-gate`, `locale` (this
route serves `"en"`; the translated read is `content-read`'s), `ratelimit` (app default).

## A product sold by variant (M79 T79.6)

`options` and `variants` are present together, on a product with variants on sale, and absent
otherwise: a product without variants serves what it served, key for key. A variant's `id` is what
`POST /cart/lines` takes as `productUnitId`. A storefront resolves the shopper's choice from this
list; the server offers no resolver and never substitutes another variant for the one asked.

`options` lists each option the variants use, in the product type's field order, and each value at
least one variant on sale has. `available` is true while a variant with that value is in stock.
Labels follow the reader's language by the rule every translated label follows; values do not.

Each variant is priced through the resolver, for the reader's currency and customer group: its own
authored price where it has one, else the product's. V1 to V5 and V8 to V10 are held by `test/endpoint/public/product-variants.test.ts`.

Each value carries `images`, the photographs an operator gave it
(`PUT /admin/inventory/products/{entryId}/option-images`, #1347): every variant with the value shows
them, so a storefront swaps the gallery when the value is chosen, from this one read. They hang off the
value and not the variant, as the owner approved it; a variant's own override does not exist. In
JSON-LD each variant is pictured by the images of the first of its values that has any.
