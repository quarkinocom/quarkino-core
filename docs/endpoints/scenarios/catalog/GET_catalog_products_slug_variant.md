---
id: GET /catalog/products/{slug}/variant
auth: public
feature: "—"
test: test/endpoint/public/product-variants.test.ts
dependsOn:
  - GET /catalog/products/{slug}
settings: []
i18n: n/a
notes: "Null and never a substitute: the nearest size on sale is not the size that was chosen."
---

# GET /catalog/products/{slug}/variant — which variant the chosen options are

- **Tier:** 1 · **Auth:** public · **Area:** catalog
- **Test:** `test/endpoint/public/product-variants.test.ts`

## Why it exists

A product's page already lists its `options` and `variants`, and a storefront that holds the list
resolves a shopper's choice itself. One that cannot (a server-rendered form, a link carrying the
choice) asks here: `?option=size:m`, once per option the product varies by (M79 IDEA-79.3, #1348).

## The one rule

The answer is the variant on sale whose combination is **exactly** what was chosen, or `null`. It is
never the nearest: a shopper who chose M and is handed L has been sold something they did not
choose, and the cart would take its id without complaint. So `null` is the answer for a value no
variant has, a retired variant, an option the product does not vary by, an option named twice, and
a choice that leaves one of the product's options out. A value is matched whole and as written.

It reads the product through the page's own read, so it is found, gated and priced exactly as the
page is: an unknown or unpublished product is the page's 404, and the variant is the object the
page lists, at the reader's price.

## 🔒 A signed-in caller's answer is never publicly cached (F-057)

A guest keeps the public directive and its validator. A caller who sends a credential gets
`Cache-Control: private, max-age=0, no-store`, because the entitlement filter makes the answer theirs
(members-only entries appear for a member), and a shared cache that stored it would serve it to the
next reader. Both answers carry `Vary: Cookie, Authorization`. Proved in
`test/endpoint/public/catalog.test.ts`.

| #   | Given / When                                                       | Then                                                                                                          | Class      |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ---------- |
| R1  | a shirt in three sizes, L priced on its own; `option=size:l`       | 200; the variant equals the page's entry for L, at L's price                                                  | happy      |
| R2  | a size nobody sells; a retired one; an unknown option; `L` for `l` | 200 `{ variant: null }` each, though L is in stock                                                            | happy      |
| R3  | two options for a product that varies by one; one option twice     | 200 `{ variant: null }`                                                                                       | happy      |
| R4  | a product without variants                                         | 200 `{ variant: null }`                                                                                       | happy      |
| R5  | no `option`; `size`; `:l`; four options; an undeclared parameter   | 400 `REQUEST_VALIDATION`                                                                                      | validation |
| R6  | an unknown slug; a draft                                           | 404, as the page answers them                                                                                 | notfound   |
| R7  | 🔒 the same URL as a guest, then signed in (F-057)                 | guest: the public directive; signed in: `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both | happy      |
