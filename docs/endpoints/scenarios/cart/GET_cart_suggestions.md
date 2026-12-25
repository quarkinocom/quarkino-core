---
id: GET /cart/suggestions
auth: public
feature: cart
test: test/endpoint/cart/suggestions.test.ts
dependsOn:
  - GET /cart/
  - GET /catalog/products
settings: []
i18n: per-locale
notes: "🔴 Only the basket's own shop: the pairs and the shared collections cross organisations in the data, and both the candidates and the cards are narrowed to the basket's organisation."
perf:
  notBenchable: "to be measured on a quiet machine before rc.3"
---

# GET /cart/suggestions — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart`
- **Depends on:** `GET /cart/`, `GET /catalog/products`
- **Test:** `test/endpoint/cart/suggestions.test.ts`

## What it is for

The row under a basket: "you may also want". It answers product cards, the product list's own, so a
client renders them with the component it already has.

## Where the suggestions come from

Two sources, in this order, ties by id so the same basket answers the same row:

1. **Saved together** with the basket's products: the precomputed pairs behind
   `GET /entries/{id}/related` (M66 T66.3), strongest support first. Every stored pair is above the
   privacy floor of five distinct people, so nothing here says what one person saved.
2. **Sharing the basket's collections and brands**, as reference edges, most shared first. This one
   looks at no behaviour, so it answers on a shop that has none yet.

What is in the basket or saved for later is never offered back, nor a piece already sold. The
cards come from the product list's read (`productCardsByIds`), so a product this reader may not see
(a membership gate, another price list), or that is not a published product of the shop, is absent,
and prices are this reader's. An empty basket, or one with nothing related, is an empty row and
never "popular" in its place: a silent substitute would make the feature's coverage unmeasurable.

## 🔴 One shop

A pair is computed from what the instance's readers saved, so it crosses shops, and a collection
could be pointed at by another shop's product. The candidates are read in the basket's organisation
and the cards are narrowed to it again; S3 seeds both crossings and requires neither to appear, and
the other shop's basket to be offered its own product.

## What the lenses produced

- **The customer lens** asked whether the row can tell one person what another bought. It cannot:
  the pairs are saves, not purchases, and none below the floor exists.
- **The super-admin lens** asked for the shop boundary, which is S3.
- **The UI lens** asked for cards it can render as the grid's; they are the grid's.

| #   | Given / When                                                                          | Then                                                                         | Class      |
| --- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| S1  | a lamp in the basket; a bulb sharing its collection and brand, a shade its collection | 200 `[bulb, shade]`, priced cards; `private, no-store`; the lamp not offered | happy      |
| S2  | a vase saved together with the lamp, a shade sharing its collection                   | 200 `[vase, shade]`: saved together first                                    | happy      |
| S3  | 🔴 another shop's product paired with the lamp and in its collection                  | never offered; that shop's basket is offered its own product only            | ownership  |
| S4  | a product saved for later, a sold one, both in the lamp's collection                  | neither offered                                                              | happy      |
| S5  | an empty basket; a basket with nothing related                                        | 200 `[]` both                                                                | notfound   |
| S6  | `limit=2`; `limit=21`; `limit=x`                                                      | two cards; 400 naming `limit`; 400 naming `limit`                            | validation |

**Not applicable:** `unauth` and `forbidden` (public; the cookie is the basket's credential, see
`GET_cart.md`), `conflict` (a read), `list` paging (a bounded row of at most 20), `ratelimit`: the
`public-unauthenticated` tier applies and the route declares no limit of its own. `feature-gate` is
the cart's own, covered by `GET_cart.md`.
