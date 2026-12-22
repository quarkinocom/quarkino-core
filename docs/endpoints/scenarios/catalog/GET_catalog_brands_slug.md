---
id: GET /catalog/brands/{slug}
auth: public
feature: "—"
test: test/endpoint/public/catalog.test.ts
dependsOn:
  - GET /catalog/brands
settings: []
i18n: n/a
notes: "🔴 A membership list is the third place the visibility rule has to hold, and the one it is most often forgotten in."
---

# GET /catalog/brands/{slug} — scenarios

- **Auth:** public
- **Depends on:** `GET /catalog/brands`
- **Test:** `test/endpoint/public/catalog.test.ts`

## The third place the same rule has to hold

A draft product must be absent from the list, uncounted in the facets, and absent from **its brand's
page**. The third is the one that goes wrong, because a membership query is usually written after the
main list and reads as a different problem — "which products belong to this brand" rather than "which
products may a visitor see".

The scenario asserts the published sibling is present alongside, so "the draft is absent" is not
satisfied by an empty response. Sabotaging the catalogue's `status` predicate turns this red together
with the list and facet scenarios, which is the evidence that all three read the same rule.

## A house with nothing to show is a 200

An empty brand page is an empty list with `total: 0`, not a 404. The house exists; it simply has
nothing in stock, and a 404 would send a shopper following a navigation link to an error page.

## 🔒 A signed-in caller's answer is never publicly cached (F-057)

A guest keeps the public directive and its validator. A caller who sends a credential gets
`Cache-Control: private, max-age=0, no-store`, because the entitlement filter makes the answer theirs
(members-only entries appear for a member), and a shared cache that stored it would serve it to the
next reader. Both answers carry `Vary: Cookie, Authorization`. Proved in
`test/endpoint/public/catalog.test.ts`.

| #   | Given / When                                       | Then                                                                                                          | Class    |
| --- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------- |
| S23 | a published product under the house                | 200; the brand and its products, with paging metadata                                                         | happy    |
| S24 | 🔴 a draft product beside a published one          | only the published one, and `total: 1` — AC 4                                                                 | happy    |
| S25 | an unknown slug                                    | 404 in the standard envelope                                                                                  | notfound |
| S26 | a published house with nothing in stock            | 200 with an empty list — not a 404                                                                            | list     |
| S27 | 🔒 the same URL as a guest, then signed in (F-057) | guest: the public directive; signed in: `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both | happy    |

**Not applicable:** `validation` (a slug and paging), `round-trip` (read-only), `unauth` and
`forbidden` (public), `conflict`, `ownership`, `feature-gate`, `locale`, `pii` (the products carry no
user; the leak assertion lives on the product list, which serves the same card projection),
`ratelimit` (app default).

## The cards are read for the reader, as the grid's are (F-456)

The product cards on this page are priced for the signed-in caller: their customer group's price list,
the `?currency=` they ask for (the same parameter the grid takes) and their language, through the same
price context `GET /catalog/products` builds. A member therefore sees on this page the price the grid
shows. Test: `test/endpoint/public/catalog.test.ts`, S35 and S36. Because the answer now depends on the
reader, the route's cache directive is the reader-aware one (F-057): public for a guest, never stored for
a signed-in caller.
