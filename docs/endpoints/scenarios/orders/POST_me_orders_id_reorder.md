---
id: POST /me/orders/{id}/reorder
auth: user
feature: cart
test: test/endpoint/orders/reorder.test.ts
dependsOn:
  - POST /auth/otp/verify
  - GET /me/orders/{id}
settings:
  - pricing_enabled
i18n: n/a
notes: "Each line of the order through `addLineToCart`, the door `POST /cart/lines` is; a refused line is skipped with that add's key, and the others still go in."
---

# POST /me/orders/{id}/reorder — scenarios

- **Auth:** user · **Feature:** `cart` · **Test:** `test/endpoint/orders/reorder.test.ts`

## What "buy again" is, and is not

The lines of one of the reader's orders put in their basket, each as `POST /cart/lines` would put it:
the same function, one line at a time, so a reorder can never add what an add would refuse. On sale
in this storefront, the same unit, in stock, the quantity it can give, within its cap, priced, in
the basket's currency, not refused by a module. A refused line is skipped with the add's own key,
and the rest still go in: five lines with one sold out are four lines and one reason. A line the
basket holds already is skipped (`cart.piece_already_in_cart`) and keeps the quantity the shopper
set. A line typed in at the desk, or whose product was deleted, has nothing to add
(`cart.product_not_found`). The gift packaging line (`origin: "gift_packaging"`) is the basket's, not
a piece: it is left out silently, neither added nor in `skipped`, and the wrapping is chosen again on
the basket (S5).

Prices are today's, as for any add; nothing of the order's money is carried over. Nothing is held:
checkout holds, as for any line. The answer is the basket, `added[]` and `skipped[]`, so the client
says "3 added, 1 sold out" without another read.

| #   | Given / When                                                                 | Then                                                                                                                                                                | Class                 |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | 🔴 an order of a scarf on sale, a sold-out lamp and a line typed at the desk | 200; `added` the scarf at quantity 1; `skipped` the lamp (`cart.piece_no_longer_available`) and the typed line (`cart.product_not_found`); the row at today's price | happy + round-trip    |
| S2  | the same reorder again                                                       | `added` empty; the scarf skipped as `cart.piece_already_in_cart`; still one row                                                                                     | conflict              |
| S3  | 🔒 another customer's order                                                  | 404; no basket has a row                                                                                                                                            | ownership             |
| S4  | no cookie; the `cart` feature off                                            | 401; 404                                                                                                                                                            | unauth + feature-gate |
| S5  | an order of a scarf and its gift packaging line                              | 200; `added` the scarf; `skipped` empty: the packaging is left out silently                                                                                         | happy                 |

**Not applicable:** `validation` (no body), `locale` (keys, not text), `ratelimit` (the authenticated
write tier).
