# Top-up products

The amounts of credit on sale: "20 of credit for 18", in which currency, at a gateway, in an app store, or both. An instance needs them when a store only sells fixed products, or when it wants to give a bonus on larger amounts.

## Who, and what must be true first

- **Adding or changing an amount on sale is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Operator** with `wallet_top_up_products.list`, `.view`, `.create`, `.edit` (all with `settings:manage`). Screen "Top-up products", `/commerce/wallet-top-up-products`. The `wallet` switch is on.
- `wallet_deposit_mode` must be `products` or `both`, or nobody sees them.
- `wallet_top_up_min_price` may set the least price per currency.
- To sell in a store: a receipt provider composed and configured. To sell by payment: a working payment method in the price's currency.

## The map

```mermaid
flowchart TD
  N["Create, off by default"] --> OFF["Disabled"]
  OFF -->|"PATCH enabled true"| CH{"Sellable?"}
  CH -->|"store half filled"| S1["422 wallet.top_up_store_incomplete"]
  CH -->|"store provider missing"| S2["422 wallet.receipt_provider_unavailable"]
  CH -->|"no way at all"| S3["422 wallet.top_up_product_unsellable"]
  CH -->|"a store or a payment works"| ON["Enabled"]
  ON --> V{"Visibility"}
  V -->|"listed"| PUB["On the public list"]
  V -->|"unlisted"| HID["Only by its key"]
  ON -->|"PATCH enabled false"| OFF
  ON -.->|"provider goes away"| DEAD["Enabled, not offered"]
```

## Journeys

### J1. An operator puts three amounts on sale

**Where they are.** The screen, empty.

1. `GET /admin/wallet/top-up-products/` → none yet. Each row would show `providerAvailable` and `paymentAvailable`: does each way work **now**. `receiptProviders` beside them is what `providerKey` may be: each composed store with its `label` and `ready` (is it connected).
2. "New": key `credit-20`, title, credit and its currency, price and its currency (left out: the credit's), "sold by payment". `POST /admin/wallet/top-up-products/` → 201, **disabled**, listed. No title: the key is used.
3. They look at it: `GET /admin/wallet/top-up-products/{key}`.
4. `PATCH /admin/wallet/top-up-products/{key}` `enabled: true` → 200. Now the site's list has it ([topping up](topping-up.md) J1).
5. They translate title and description with the instance's translation screens (`walletTopUpProduct` is translatable; 06-editorial).

**Result.** On sale at once.

**If, and else.**

| What is different                                   | Answer                                                                         | What the person sees                                     | What next                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------- |
| Key not small letters, digits, `_ . -`, 2 to 64     | 400                                                                            | —                                                        | —                                             |
| Key taken                                           | 409 `wallet.top_up_product_key_taken`                                          | —                                                        | Another; also after a second click on "Save"  |
| Store chosen without its product id, or the reverse | 422 `wallet.top_up_store_incomplete`                                           | Error at the missing half                                | Fill it                                       |
| Enabling with a store that is not there             | 422 `wallet.receipt_provider_unavailable`                                      | —                                                        | Add "sold by payment", or configure the store |
| Enabling with no way                                | 422 `wallet.top_up_product_unsellable`                                         | —                                                        | Same                                          |
| Price under the least                               | 422 `wallet.top_up_price_below_minimum`                                        | —                                                        | Higher, or change the setting                 |
| Too large for a wallet                              | 422 `wallet.amount_too_large`                                                  | —                                                        | —                                             |
| A currency the instance does not have               | 422 `currency.not_found`, naming `currencyCode` or `priceCurrencyCode` (F-533) | Field error                                              | Add the currency first, or pick another       |
| Mode is `free_amount`                               | 201, on sale nowhere                                                           | The operator sees "enabled"; customers see an empty list | Change the setting                            |
| No permission                                       | 403                                                                            | —                                                        | —                                             |

**What else changes.** Audit row on create and change (names of the changed fields and the resulting amounts).

**Order and time.** No cache. **Can it be taken back.** Disable it. There is no delete.

### J2. An operator changes a price on a busy evening

**Where they are.** The product's page.

1. `PATCH …/{key}` with a new `priceMinor` → 200.
2. Deposits already begun keep the price and credit they began with. New ones get the new price.
3. Key and the credit's currency cannot be changed: a new product, the old one disabled. The price's currency can, and is checked to exist (422 `currency.not_found`).

**Result.** Two prices are payable at once until the old deposits close.

**If, and else.** Unknown key: 404 `wallet.top_up_product_not_found`. Empty body: 400. A store's price is the store's: changing `priceMinor` here does not change it there, and nothing compares the two. Changing the **store's product id** does not reach a purchase already begun: the deposit keeps the id it was opened with ([topping up](topping-up.md), first item). Two operators: the last save wins per field.

**What else changes.** Audit without the value before. **Order and time.** Immediate. **Can it be taken back.** By another change; the old value must be known from elsewhere.

### J3. A way to sell stops working

**Where they are.** A gateway method was disabled elsewhere.

1. `GET /admin/wallet/top-up-products/` → rows that are `enabled` with `paymentAvailable: false` and `providerAvailable: false`.
2. The public list drops them by itself; a customer holding the key gets 404.
3. They put a method back ([payment methods](payment-methods.md)) or disable the product.

**Result.** Nothing is sold that cannot be paid. **If, and else.** Nobody is told; the list must be looked at. **What else changes.** Nothing. **Order and time.** Asked anew on every read. **Can it be taken back.** It comes back by itself.

## Seen as a product

1. **Fixed (F-533):** both currencies, on create, and the price's on an edit, must be among the instance's currencies: 422 `currency.not_found` naming the field (`src/services/wallet/wallet-top-up.service.ts`, `assertCurrenciesExist`). The credit's currency stays fixed after creation, by decision (api-versioning, "payments, orders and wallets, round 2"): a deposit opened with it keeps it.
2. The audit row has no old amounts (checked). "Who made the 20 cost 2" can be answered, "what was it" cannot.
3. Warn when a product is enabled while the mode hides products.
4. Warn before changing a store's product id, with the number of open store deposits.
5. No preview of the bonus: credit 20 for 18 should be shown as 11% extra, and credit below price should warn.
6. An "enabled but not sellable" product deserves a notice to the operators; today a whole shelf can go empty silently.

## Operations told here

| Operation                                   | Journey | Scenario document                                                                     |
| ------------------------------------------- | ------- | ------------------------------------------------------------------------------------- |
| `GET /admin/wallet/top-up-products/`        | J1, J3  | [scenario](../../endpoints/scenarios/admin/GET_admin_wallet_top_up_products.md)       |
| `POST /admin/wallet/top-up-products/`       | J1      | [scenario](../../endpoints/scenarios/admin/POST_admin_wallet_top_up_products.md)      |
| `GET /admin/wallet/top-up-products/{key}`   | J1      | [scenario](../../endpoints/scenarios/admin/GET_admin_wallet_top_up_products_key.md)   |
| `PATCH /admin/wallet/top-up-products/{key}` | J1, J2  | [scenario](../../endpoints/scenarios/admin/PATCH_admin_wallet_top_up_products_key.md) |
