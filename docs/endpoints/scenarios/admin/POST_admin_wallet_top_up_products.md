---
id: POST /admin/wallet/top-up-products/
auth: admin
feature: wallet
test: test/endpoint/admin/wallet-top-up-products.test.ts
dependsOn: []
settings:
  - wallet_top_up_min_price
i18n: n/a
notes: "🔴 A product switched on is a promise that it can be bought: enabled needs a way of selling it that works now, a connected store or a payment somebody takes."
---

# POST /admin/wallet/top-up-products — scenarios

- **Auth:** admin (`wallet_top_up_products.create`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-top-up-products.test.ts`

## 🔴 A product on sale is a promise that a purchase can be verified

A product says how much credit a purchase is worth (`creditMinor`), what the buyer is expected to
pay (`priceMinor`, for display and reports, never trusted as what was paid), and which receipt
provider verifies a purchase of it. Switched on with no such provider composed it would send a
buyer to a store to pay for credit no confirm could grant, so S3 is the refusal that matters: 422,
for an unknown provider and for the wallet's own empty one (`none`) alike.

Switched off, a product with an unknown provider is kept: an operator prepares the catalogue
before the store's module is deployed. `providerAvailable` says which it is.

| #   | Given / When                                                            | Then                                                                 | Class              |
| --- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------ |
| S1  | a valid product                                                         | 201, switched off; the row; an audit entry carrying credit and price | happy + round-trip |
| S2  | `enabled: true` where the store is connected                            | 201, switched on                                                     | happy              |
| S3  | 🔴 `enabled: true` with an unknown provider, then with `none`           | 422 `wallet.receipt_provider_unavailable`; nothing written           | conflict           |
| S4  | a key that exists                                                       | 409; the first product unchanged                                     | conflict           |
| S5  | a missing field; credit 0; price −5; `eur`; a bad key; a stray property | 400 each; nothing written                                            | validation         |
| S6  | 🔴 no session; a customer; an admin without `settings:manage`           | 401, 403, 403; nothing written                                       | unauth + forbidden |
| S7  | the `wallet` feature off                                                | 404                                                                  | feature-gate       |

## Sold by payment, priced in another currency, and never under the floor (M81 T81.9)

A product is sold at a store (`providerKey` and `providerProductId`, together), through a payment
method (`soldByPayment`), or both. The rule S3 holds is now "by at least one way, and by one that
works now": a product with neither cannot be saved switched on (S9), and neither can one sold only
by payment on an instance where no module takes payments (S10). Switched off, either is a draft and
is kept.

`priceMinor` is in `priceCurrencyCode`, which is the credit's currency unless the body says
otherwise. The setting `wallet_top_up_min_price` is a floor an operator sets, by the currency of the
price (`{"IRT": 50000}`); a price under it is 422 `wallet.top_up_price_below_minimum` (S11), and a
currency it does not name has no floor. A value that is not a map of currency codes sets no floor
(S12): a product that could not be saved because of a typing mistake on another screen would be the
worse fault.

`title` is optional here and defaults to the key, as the upgrade named the products it found: the
body M80 documented before M81 (a shape no release carried) still creates a product (S8).

These are in `test/endpoint/wallet/top-up-by-payment.test.ts`.

| #   | Given / When                                                                  | Then                                                                                    | Class              |
| --- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------ |
| S8  | sold by payment, priced in IRT, unlisted, switched on; then M80's body        | 201; the row; `providerKey: "none"`, `paymentAvailable`; the second is named by its key | happy + round-trip |
| S9  | 🔴 `enabled: true` with neither a store nor `soldByPayment` (T81.9 AC6)       | 422 `wallet.top_up_product_unsellable`; nothing written; switched off, 201              | conflict           |
| S10 | 🔴 sold only by payment, switched on, where nobody takes payments (AC6)       | 422, nothing written; with a connected store as well, 201                               | conflict           |
| S11 | 🔴 a floor of 50,000 for IRT: 49,999 IRT; 50,000 IRT; 1 in a currency without | 422 `wallet.top_up_price_below_minimum`, nothing written; 201; 201 (AC7)                | validation         |
| S12 | a floor that is not a map; one with a lower-case code and a negative number   | no floor: 201                                                                           | validation         |

**Not applicable:** `notfound`, `ownership` (instance configuration), `list`, `locale` (the title
is written here in the operator's language and translated on the translation surface), `pii`.
