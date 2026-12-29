---
id: GET /catalog/facets
auth: public
feature: "—"
test: test/endpoint/public/catalog.test.ts
dependsOn:
  - GET /catalog/products
settings: []
i18n: n/a
notes: "A facet count is a promise about a list. The scenario compares every value against the list it produces, not one."
---

# GET /catalog/facets — scenarios

- **Auth:** public
- **Depends on:** `GET /catalog/products`
- **Test:** `test/endpoint/public/catalog.test.ts`

## A count is a promise, and it is checked against what it promises

"Black (12)" tells a shopper that clicking it shows twelve bags. If it shows eleven, the shop looks
broken in the specific way that makes people stop trusting the filters — and nothing in the response
is wrong on its own. The count is right about _something_; it is just not right about the list.

So the scenario does not check a count. It takes **every facet value the endpoint returned**, applies
it as a filter, and asserts the list's `total` equals the count claimed — with a non-vacuity check
that at least four values were actually compared, since an empty facet set satisfies the loop
trivially.

The same again with a filter already applied, which is the case that catches the two queries drifting
apart: the aggregation and the list must narrow together.

## Why they agree today

`facetProducts` and `searchProducts` both call `buildWhere(filters)`. There is one description of the
predicate, so there is nothing to drift. The facet dimensions come from the filter registry rather
than a second list beside it — the module comment records that a previous version kept
`FACET_DIMENSIONS` next to `buildWhere`, which is two descriptions of the same columns and drifts in
the direction that produces a count nobody can reconcile.

That is worth knowing before somebody optimises one of the two queries. Sabotaging the facet's
`where` to ignore the applied filters turns the filtered-count scenario red; adding one to every
count turns three red.

## Empty is a shape, not an absence

A filter matching nothing returns every facet family present and empty — `brand: []`,
`availability: []`, and each of the product type's facet fields under `attributes` with
`options: []` — rather than the families disappearing. A storefront renders its filter panel from this
response, and a missing key is a panel that loses its controls the moment a search returns nothing,
which is exactly when a shopper wants to widen it.

It is also the aggregation most likely to throw. An empty `GROUP BY` over an empty set is fine; a
`rows[0]!` beside it is not, and this is where such a thing would live.

## The visibility rule has to be applied twice

A draft must not be counted. That is the same rule as the list's, applied in a second query — and it
is the place it is most often forgotten, because the leak shows as a **number** rather than as a
product. Nobody looking at "Black (2)" sees the draft; they see a count that is one too high, which
reads as a caching problem.

## 🔒 A signed-in caller's answer is never publicly cached (F-057)

A guest keeps the public directive and its validator. A caller who sends a credential gets
`Cache-Control: private, max-age=0, no-store`, because the entitlement filter makes the answer theirs
(members-only entries appear for a member), and a shared cache that stored it would serve it to the
next reader. Both answers carry `Vary: Cookie, Authorization`. Proved in
`test/endpoint/public/catalog.test.ts`.

| #   | Given / When                                                                                                                                                                          | Then                                                                                                                                                                | Class      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S11 | 🔴 three products across two colours and two materials                                                                                                                                | every facet value's count equals the `total` of the list it produces — AC 2                                                                                         | happy      |
| S12 | 🔴 the same, with a colour already applied                                                                                                                                            | the material counts still equal their lists — the two queries narrow together — AC 2                                                                                | happy      |
| S13 | 🔴 a filter matching nothing                                                                                                                                                          | 200 with every family present and empty, never a 500 — AC 1                                                                                                         | list       |
| S14 | 🔴 a draft beside a published sibling                                                                                                                                                 | the colour count is 1, not 2 — the rule holds in the aggregation too — AC 4                                                                                         | happy      |
| S15 | an unknown sort, an unknown field                                                                                                                                                     | 400, the same refusals as the list                                                                                                                                  | validation |
| S33 | Persian labels written for the colour field and one of its options, read with `Accept-Language: fa`                                                                                   | the field's and the option's labels in Persian, an untranslated option under its own text, the values unchanged; the English read is a separate cache entry (#1286) | locale     |
| S34 | 🔒 the same URL as a guest, then signed in (F-057)                                                                                                                                    | guest: the public directive; signed in: `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both                                                       | happy      |
| S35 | 🔒 entries in early access, behind an entitlement, after a lapsed member's term, of another organisation's members and for a role; a guest, an outsider, three kinds of member (#336) | `total` counts what the grid lists for that reader                                                                                                                  | pii        |

## Collections, the total, and the disjunctive mode

The answer carries `collections`, the published collections the matching products are in through
the product type's REFERENCE fields, each with how many, and `total`, the products every filter
matches. Both are counted as the list is: a collection's count is the list's `total` with that
collection applied, and `total` is the list's `total`. A draft product is not counted and a
collection the public cannot read is not named.

`facetMode=disjunctive` is opt-in. Each group's counts (brand, availability, each attribute, the
collections) then ignore that group's own filter and keep every other, so a count is what the list
would hold with that value chosen instead: a multi-select panel's numbers. Without it, every count is
over all the filters, as before. Only a group whose own filter is applied costs another scan. The
mode is in the cache key. Held in `test/endpoint/public/catalog-facets-modes.test.ts`.

**What a cold read costs now.** The section below says one scan, and it was true of the counts
alone. A cold read is now three queries over the same predicate, run together: the one-scan
counts, the collections (a join through `entry_references`), and the `total`. In the disjunctive
mode, each group whose own filter is applied adds one more counting scan; none is added for a
panel with nothing ticked. The cache answers every read after the first. The bench record below
predates them and has not been re-measured.

| #   | Given / When                                                                                                                       | Then                                                                                                                                                                      | Class        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| C1  | five products, two collections, one product in both; a draft in one; a draft collection; read plain, by colour and by availability | each collection's count equals the list's total with it applied; `total` equals the list's; the draft is not counted, the draft collection not named                      | `happy`      |
| C2  | a search matching nothing                                                                                                          | `total: 0`, `collections: []`, every family present and empty                                                                                                             | `happy`      |
| C3  | a colour ticked, in the default mode and in `disjunctive`; then a colour, an availability and a collection                         | default: only the ticked colour counted, as before; disjunctive: every colour, each count the list's total for it under the other filters; the other groups the same rule | `happy`      |
| C4  | the same filters in `disjunctive`, then in the default mode                                                                        | each its own answer: the cache keeps the two apart                                                                                                                        | `happy`      |
| C6  | "in stock" ticked, default and disjunctive                                                                                         | default: only `in_stock`; disjunctive: `sold` counted too, each the list's total for it, and the colours still under the availability filter                              | `happy`      |
| C5  | `facetMode=or`; `facetMode` on the product list                                                                                    | 400 each                                                                                                                                                                  | `validation` |

## 🔴 One scan, and a cache the sidebar is served from (#1138)

#1134 measured this route at **578 ms p95** against tier 1's 50. It counted each dimension with its
own `GROUP BY`: six queries, one after another, each reading every matching product document again,
about 40 ms each at 2 006 products. Now:

- **One scan.** `jsonb_to_record` parses each document once into the columns the facets read, and a
  `VALUES` row per dimension groups them in one pass: 29 ms of SQL for all six. The registry carries
  each facet's `jsonKey` for this, because the six `data->>'…'` expressions in the same scan
  measured 114 ms: each `->>` detoasts the document again. Held by `product-query.test.ts`: one
  query however many dimensions, and every count equal to an oracle computed from the rows.
- **A cache** (`catalog-facets-cache.ts`), keyed by the filters, the reader's entitlement keys and
  the storefront, so one audience's counts are never another's. An entry write bumps its generation
  inside `bustContentPagesForEntry`, the call every entry write already makes, so a product made
  members-only stops being counted on the next request. The writes that bust nothing (a
  reservation moving `availability`, an import) are bounded by its 60 s TTL. Held by
  `catalog-facets-cache.test.ts`.

The committed record is the cached sidebar, which is what a shopper on a category meets. The cold
computation is in its note.

**Not applicable:** `round-trip` (read-only), `unauth` and `forbidden` (public), `notfound` (takes no
id), `conflict`, `ownership`, `feature-gate`, `pii` (the response is
values and integers — it carries no user, which is why the leak assertion lives on the list),
`ratelimit` (app default).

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

## The counts are the signed-in caller's own (F-455)

The facets are counted for the caller the request names, as the grid is listed: a member's counts include
the members-only products their grid shows, and a guest's do not. The controller used to pass no user, so
a member's sidebar counted less than the list beside it. Test: `test/endpoint/public/catalog.test.ts`, S34.

## The categories, and what a parent counts (#64)

`categories` is the shop's menu with numbers: the active terms of the vocabularies that classify products, as a flat
tree, each parent first. A count is the list's `total` with that category applied, so a parent's holds its
descendants' products, each product once however many of them it is filed under. That differs from
`GET /taxonomies/{key}`, whose badge counts what is filed under the term itself, because its own page lists that. A
category that holds nothing this reader may open is not named (#336). Held in
`test/endpoint/public/catalog-categories.test.ts`; a cold read costs one more query than it did.

| #   | Given / When                                                                 | Then                                                                               | Class    |
| --- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------- |
| K2  | `category` names nothing                                                     | `total: 0`, `categories: []`                                                       | `happy`  |
| K3  | a category retired with one below it                                         | neither is named, and the parent no longer counts their products                   | `happy`  |
| K4  | a flat, a retired and a non-product vocabulary, and one for any type         | only the last one's term is a category                                             | `happy`  |
| K7  | three levels, a product in two of them, a draft; plain and under two colours | parents first, every count the list's total for that category, the draft uncounted | `happy`  |
| K8  | `category` applied, default and disjunctive                                  | default: only that branch; disjunctive: every category                             | `happy`  |
| K9  | a category whose only product is members-only, read by a guest               | not named                                                                          | `pii`    |
| K10 | a translated name, read with `Accept-Language: fa`                           | the Persian name                                                                   | `locale` |
