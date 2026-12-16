---
id: GET /wallet/top-up-products
auth: public
feature: wallet
test: test/endpoint/wallet/top-up-products.test.ts
dependsOn: []
settings:
  - wallet_deposit_mode
i18n: per-locale
notes: "A product is listed only while it is switched on, listed, AND can be bought right now: at a connected store, or by a payment a composed module takes."
---

# GET /wallet/top-up-products — scenarios

- **Auth:** public · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/top-up-products.test.ts`

A price list, readable by anybody. It answers two things: `mode`, which says what
`POST /me/wallets/{id}/deposits` accepts on this instance, and `products`, what is on sale.

"On sale" is two conditions and S2 is the second: a product switched on whose receipt provider no
composed module declares is not listed, because a purchase of it could not be verified. The same
database behind an instance without the store's module answers an empty list.

At most 100 products are listed, in the operator's order (`sortOrder`, then price). There is no
paging: a top-up screen shows a handful.

| #   | Given / When                                              | Then                                                       | Class        |
| --- | --------------------------------------------------------- | ---------------------------------------------------------- | ------------ |
| S1  | three products, one switched off, mode `products`         | 200; the two on sale in `sortOrder`; the documented fields | happy + list |
| S2  | 🔴 the same product, read where its store is not composed | 200 with an empty list                                     | happy        |
| S3  | mode `free_amount`; a mode value nobody defined           | an empty list and `free_amount` both times                 | happy        |
| S4  | the `wallet` feature off                                  | 404                                                        | feature-gate |

## How each product is sold (M81 T81.9)

A product has a name (`title`, with a `description`), a credit and a price that are two amounts in
two currencies (`creditMinor` in `currencyCode`, `priceMinor` in `priceCurrencyCode`), and `sales`:
the ways it can be bought **right now**. `sales.receipt` names the store, where the product has one
and it is connected; `sales.payment` is true where the product is sold by payment and a composed
module takes payments. A product with neither is not listed, which is S2's rule with a second way
of satisfying it. An `unlisted` product is never listed and is bought by its key (S6).

`providerKey` and `providerProductId` stay where M80 answered them before M81, a shape no release
carried: the store of `sales.receipt`, or `none`, the provider that knows no store.

`title` and `description` are the operator's words, translatable as `walletTopUpProduct`, and are
answered in the language the request asked for (S5).

These are in `test/endpoint/wallet/top-up-by-payment.test.ts`.

| #   | Given / When                                                        | Then                                                                              | Class  |
| --- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------ |
| S5  | a product sold by payment, with a Persian title; `?locale=en`, `fa` | the documented fields; `sales: { payment: true }`; the title in each language     | locale |
| S6  | 🔴 an `unlisted` product beside a listed one                        | only the listed one                                                               | list   |
| S7  | 🔴 three products, on an instance without payments and on one with  | without: only the one with a connected store, `payment: false`; with: two of them | happy  |

**Not applicable:** `unauth`, `forbidden`, `ownership` (public, and nothing in it is anybody's),
`validation` (no input), `notfound`, `conflict`, `round-trip` (a read), `pii`.
