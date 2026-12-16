---
kind: migration
action: none
---

One migration, `20261012143257_wallet__top_up_product_price_and_payment`, gives a wallet top-up
product a name, a price in a currency of its own, a visibility and a second way of being sold, and
lets a deposit record the price it was opened at (M81 T81.9). It only adds: `wallet_top_up_products`
gains `title`, `description`, `price_currency_code`, `visibility` and `sold_by_payment`, its
`provider_key` and `provider_product_id` become nullable, and `wallet_deposits` gains `price_minor`
and `price_currency_code`. Every row of the products table is updated by the backfill, and the table
is analysed after it; it holds as many rows as an instance sells products. Nothing is asked of an
instance that upgrades.

**What an existing product becomes.** Its `title` is its key, its price is in the currency it
credits, it is `listed`, and it is sold at its store and not by payment. It is listed and bought
exactly as before. A key for a title is ugly and correct: rename the products in the panel
(`PATCH /admin/wallet/top-up-products/{key}` with `title`), and translate the names on the
translation surface, where they appear as `walletTopUpProduct`.

**What changes for a client.** Nothing it already reads is removed or renamed.

- `GET /wallet/top-up-products` also answers `title`, `description`, `priceCurrencyCode` and
  `sales`. `providerKey` is still always answered; for a product that is not sold at a store, which
  no upgraded instance has until an operator creates one, it is `none`.
- `POST /me/wallets/{id}/deposits` also accepts `methodKey`, and also answers `payment` wherever the
  instance takes the money itself. For a free amount `deposit.clientSecret` is answered as before;
  `payment.next` is where a redirect or an offline method's instructions are, which the answer of
  1.0 had no place for and dropped.
- A free amount whose payment cannot be started because the method is not enabled, or cannot take
  the wallet's currency, now leaves its deposit `CANCELLED` and not `PENDING`.
- A deposit opened to be bought at a store can no longer be paid for through `POST /me/payments`
  by naming it as a `wallet_deposit`: it is confirmed by its receipt alone.

**What changes for an operator.** A product can be sold through a payment method
(`soldByPayment`), priced in another currency than it credits (`priceCurrencyCode`), kept off the
public list (`visibility: "unlisted"`), and held to a lowest price by the new setting
`wallet_top_up_min_price`, a JSON map of currency to minor units that is empty by default
(`docs/wallet.md`). Selling by payment needs the `payments` module composed and its feature on.

**For a module author: `wallet.topUp.payment` is wider.** The point is `experimental`. Until 2.0.0
its request was `{ userId, walletId, amountMinor }`, and whoever answered opened the deposit and
answered `{ depositId, status, amountMinor, currencyCode, clientSecret, publishableKey }`. Now the
wallet opens the deposit, and the request also carries `depositId`, `methodKey` (null where the
buyer was offered no choice), `priceMinor` and `priceCurrencyCode`; the answer is the payment's
session (`transactionId`, `trackingCode`, `status`, `amountMinor`, `currencyCode`, `method`,
`next`), the shape `paymentsApi.start` answers. The one decorator of it is the payments module's
own. A module that wraps the point must start a payment for the deposit it is handed, and no longer
opens one.
