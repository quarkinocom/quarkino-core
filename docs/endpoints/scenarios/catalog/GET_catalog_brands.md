---
id: GET /catalog/brands
auth: public
feature: "—"
test: test/endpoint/public/catalog.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "A short, slow-changing list — and the one place `total` past the end of the page is worth asserting."
---

# GET /catalog/brands — scenarios

- **Auth:** public
- **Test:** `test/endpoint/public/catalog.test.ts`

## A list that is short and almost never changes

The houses a shop carries are a handful of rows that move perhaps twice a year. That shapes what is
worth testing: not filtering, not sorting, but that the shape is stable and that the paging metadata
is honest when a client asks for a page that does not exist — which a client will, because a cached
page count outlives a brand being retired.

`total` is of the whole published set, so page 99 of a one-brand catalogue is an empty array with
`total: 1`. A client that trusted an empty array alone would render "no brands" for a shop that has
one.

## Unpublished brands

A brand is an `Entry` like any other and is gated on `status` by the same predicate as everything
else. There is no separate rule here, which is why the draft scenarios live on the products and their
brand pages rather than being repeated: what would be tested is the same query.

## 🔒 A signed-in caller's answer is never publicly cached (F-057)

A guest keeps the public directive and its validator. A caller who sends a credential gets
`Cache-Control: private, max-age=0, no-store`, because the entitlement filter makes the answer theirs
(members-only entries appear for a member), and a shared cache that stored it would serve it to the
next reader. Both answers carry `Vary: Cookie, Authorization`. Proved in
`test/endpoint/public/catalog.test.ts`.

| #    | Given / When                                                                                   | Then                                                                                                          | Class |
| ---- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----- |
| S21  | two published brands                                                                           | 200; both, with slug, title and logo, and `total: 2`                                                          | happy |
| S22  | a page past the end                                                                            | 200 with an empty array and the true `total`                                                                  | list  |
| S21a | two brands, a product of each; the second card's `id` sent as `?brand=` to `/catalog/products` | the card's `id` is the brand's entry id, and the list holds that brand's product alone                        | happy |
| S23  | 🔒 the same URL as a guest, then signed in (F-057)                                             | guest: the public directive; signed in: `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both | happy |

**Not applicable:** `validation` (paging only, and the shared list contract's bounds are asserted in
`_meta/list-pagination-contract`), `round-trip` (read-only), `unauth` and `forbidden` (public),
`notfound` (takes no id), `conflict`, `ownership`, `feature-gate`, `locale` (a house's name is its
name), `pii` (no user in the payload), `ratelimit` (app default).
