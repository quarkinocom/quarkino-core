---
id: PATCH /admin/wallet/top-up-products/{key}
auth: admin
feature: wallet
test: test/endpoint/admin/wallet-top-up-products.test.ts
dependsOn:
  - POST /admin/wallet/top-up-products/
settings:
  - wallet_top_up_min_price
i18n: n/a
notes: "🔴 The enabled rule holds on every change: a product on sale cannot be moved to a provider nobody declares."
---

# PATCH /admin/wallet/top-up-products/{key} — scenarios

- **Auth:** admin (`wallet_top_up_products.edit`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-top-up-products.test.ts`

The key and the currency do not change: clients name the product by its key, and a deposit already
opened is in the currency it was opened in. Everything else does, and a deposit already opened
keeps the credit and the provider it was opened with, so a change reaches only what is started
after it.

## 🔴 The rule about `enabled` is checked against the result, not the request

S3 is the obvious half: switching on a product whose store nobody connects is 422. S4 is the one a
check of the body alone would miss: a product **already on sale** is moved to a provider nobody
declares, with no `enabled` in the request at all. It is refused, and allowed when the same
request switches the product off.

There is no delete. A deposit points at the product it bought; a product is switched off.

| #   | Given / When                                      | Then                                                        | Class              |
| --- | ------------------------------------------------- | ----------------------------------------------------------- | ------------------ |
| S1  | a new credit and price                            | 200; stored; an audit entry naming what changed             | happy + round-trip |
| S2  | switched on, then off                             | 200 both                                                    | happy              |
| S3  | 🔴 switching on a product on an unknown provider  | 422; it stays off                                           | conflict           |
| S4  | 🔴 a product on sale moved to an unknown provider | 422, unchanged; with `enabled: false` in the same body, 200 | conflict           |
| S5  | `key`; `currencyCode`; an empty body; credit 0    | 400 each                                                    | validation         |
| S6  | an unknown key                                    | 404                                                         | notfound           |
| S7  | no session; an admin without `settings:manage`    | 401; 403; the product unchanged                             | unauth + forbidden |

## The ways it is sold, and the floor (M81 T81.9)

The same rule as on create, checked against the result: a product left switched on with no way of
selling it that works is refused, whether the request switches it on (S8) or takes its last way
away (S9). `null` for `providerKey` and `providerProductId`, together, takes the product out of its
store, and one of the two without the other is 422 `wallet.top_up_store_incomplete` (S10): a
provider with no product id names nothing a client could buy. `description` is cleared with `null`.

The floor is asked of a price that is being set, by amount or by currency (S11), and not of one
that stands: a floor raised later does not make every other edit of the product fail (S12).

A deposit already opened keeps the credit and the price it recorded
(`POST /me/wallets/{id}/deposits` S22).

These are in `test/endpoint/wallet/top-up-by-payment.test.ts`.

| #   | Given / When                                                            | Then                                                               | Class      |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------- |
| S8  | 🔴 switching on a product with neither a store nor `soldByPayment`      | 422 `wallet.top_up_product_unsellable`; it stays off (T81.9 AC6)   | conflict   |
| S9  | 🔴 `soldByPayment: false` on a product on sale by payment alone         | 422; unchanged                                                     | conflict   |
| S10 | a provider without a product id; both; both `null`                      | 422 `wallet.top_up_store_incomplete`; 200; 200 and the row cleared | round-trip |
| S11 | 🔴 a price of 49,999 IRT under a floor of 50,000; a move into IRT (AC7) | 422 `wallet.top_up_price_below_minimum`; unchanged                 | validation |
| S12 | the floor raised above the standing price, then a new title             | 200; the price is not asked about                                  | happy      |

**Not applicable:** `ownership`, `list`, `locale`, `pii`.
