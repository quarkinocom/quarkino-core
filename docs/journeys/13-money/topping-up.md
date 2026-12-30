# Topping up

A customer buys store credit: a free amount, or one of the amounts on sale, at a gateway, by bank transfer, or in an app store. A "deposit" is the record of one such purchase. Operators can watch deposits; they decide about them only through the payment.

## Who, and what must be true first

- **Customer**, the `wallet` switch on; for a payment also what [paying](paying-for-a-record.md) needs.
- Setting `wallet_deposit_mode`: `free_amount` (default), `products`, or `both`.
- For products: some that are enabled and sellable ([top-up products](top-up-products.md)). For a store purchase: a receipt provider composed and configured.
- **Operator** "Deposits", `/commerce/wallet-deposits`: `wallet_deposits.list` and `.view` (with `users:manage`, `users:read`, or `wallet_deposits:view` alone). Reading only, the whole instance.

## The map

```mermaid
stateDiagram-v2
  [*] --> PENDING: "amount or product chosen"
  PENDING --> PAID: "payment confirmed, or store receipt accepted"
  PENDING --> FAILED: "refused, or store says refunded"
  PENDING --> CANCELLED: "payer withdrew, last open attempt"
  PENDING --> SUPERSEDED: "the same purchase credited another deposit"
  FAILED --> PAID: "late gateway confirmation"
  CANCELLED --> PAID: "late gateway confirmation"
  PAID --> REVERSED: "store refund, credit still there"
  PAID --> PAID: "store refund, credit spent, wallet frozen"
```

## Journeys

### J1. A customer adds 20 to their credit at a gateway

**Where they are.** "My wallet", "Top up". The mode decides whether they type an amount or pick one.

1. With products: `GET /wallet/top-up-products` (no credential) → up to 100 listed and sellable ones, ordered. In `free_amount` mode it is empty, and the page shows a field instead.
2. The ways to pay: `GET /payments/methods?kind=wallet_deposit&currency=…` ([methods](payment-methods.md)).
3. `POST /me/wallets/{id}/deposits` with an `Idempotency-Key` and exactly one of `amountMinor` or `productKey`, and the way → the deposit and a payment with its `next`, as in [paying](paying-for-a-record.md) J1 or J2. `returnUrl` names the page a redirect gateway sends them back to, on the instance's storefront address or one listed in `storefront_return_origins` (a deposit belongs to no organisation). Another is 422 `payments.return_url_not_allowed`, and the deposit is closed `CANCELLED`. They arrive on it with `payment` (the attempt's id, not the deposit's: `GET /me/payments/{id}` names the deposit in `payable`) and `status`, as [every return](bank-gateways.md) J2 does.
4. They pay. On return the page reads `GET /me/wallets/{id}/deposits/{depositId}` until `PAID`, then the wallet again.

**Result.** The credit lands in the same transaction as the payment's confirmation; email `wallet.credited`.

**If, and else.**

| What is different                                                                      | Answer                                                                                      | What the person sees            | What next                                                                               |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| Both or neither of amount and product                                                  | 400 `wallet.deposit_choose_one`                                                             | —                               | —                                                                                       |
| Amount typed in `products` mode                                                        | 422 `wallet.deposit_amount_unavailable`                                                     | —                               | Pick a product                                                                          |
| Product in `free_amount` mode                                                          | 422 `wallet.deposit_products_unavailable`                                                   | —                               | Type an amount                                                                          |
| Product off, or no working way to sell it                                              | 404 `wallet.top_up_product_not_found`                                                       | Gone since the list             | Reload                                                                                  |
| Product sold by payment and no way named                                               | 422 `wallet.top_up_method_required`                                                         | —                               | Choose                                                                                  |
| A way that does not sell this product                                                  | 422 `wallet.top_up_method_unavailable`                                                      | —                               | Another                                                                                 |
| Product in another currency than the wallet                                            | 422 `wallet.top_up_product_currency`                                                        | —                               | Another wallet                                                                          |
| Credit would pass the ceiling                                                          | 422 `wallet.amount_too_large`                                                               | —                               | Less                                                                                    |
| Not their wallet                                                                       | 404 `wallet.not_found`                                                                      | —                               | —                                                                                       |
| Frozen                                                                                 | 422 `wallet.frozen`, before anything is written                                             | —                               | Support                                                                                 |
| Way unknown or wrong currency                                                          | 422 as in paying; the deposit is closed `CANCELLED`                                         | A cancelled line in the history | Again                                                                                   |
| An amount, and no way to pay is set up here                                            | 422 `wallet.deposit_amount_unavailable`; the deposit is closed `FAILED`                     | "Not available here"            | Hide the amount; offer the products                                                     |
| An amount and no way named, where the default gateway is not set up but another way is | 422 `payments.method_required` by `methodKey`; the deposit is closed                        | —                               | Choose one of `GET /payments/methods`                                                   |
| A way whose gateway is not set up                                                      | 422 `payments.method_unavailable` by `methodKey`; the deposit is closed                     | —                               | Another                                                                                 |
| The gateway fails at the start                                                         | 400 (the gateway's refusal) or 502 (no answer), with **no id**; the deposit stays `PENDING` | "Try again"                     | Find it in J2 and pay it with `POST /me/payments/` kind `wallet_deposit`, or start anew |
| They pay a first attempt and a second for one deposit                                  | First credits; second is confirmed and flagged `payments.not_applied`                       | Credited once                   | An operator refunds                                                                     |
| They never pay                                                                         | `PENDING` for good                                                                          | An old line                     | Cancel its payment                                                                      |
| One cent                                                                               | 201: no minimum for a free amount                                                           | A fee larger than the credit    | —                                                                                       |
| Product price changes after the start                                                  | The deposit keeps the price, the credit and the title of that moment                        | Pays what they saw              | —                                                                                       |
| Second click, same key                                                                 | The first answer                                                                            | One deposit                     | —                                                                                       |
| Wallet frozen after paying                                                             | Credited all the same                                                                       | More credit, still frozen       | —                                                                                       |

**What else changes.** A payment, its events and flags; operators told of receipts; entry of kind deposit.

**Order and time.** The deposit is first, the payment second, the gateway third.

**Can it be taken back.** Before paying, by withdrawing the payment. After, only by a refund outside and an adjustment.

### J2. A customer reads their top-ups and rescues one

**Where they are.** "Top-ups" under the wallet.

1. `GET /me/wallets/{id}/deposits` (cursor, `status`) → each with amount, price, how it is paid (`store` or a method), the payment's code and state, a refusal's reason.
2. They open a `PENDING` one: `GET /me/wallets/{id}/deposits/{depositId}`.
3. It is a payment deposit with no live attempt: pay again with `POST /me/payments/`, `payable: {kind: "wallet_deposit", id}`.

**Result.** The same deposit is paid, not a second one.

**If, and else.** Another's: 404 `wallet.deposit_not_found` or `wallet.not_found`. A store deposit cannot be paid that way: 404 `payments.payable_not_found`; it is finished only with its store's receipt (J3). `SUPERSEDED` says "this purchase credited another line". No deposits: empty.

**What else changes.** Nothing. **Order and time.** Newest first. **Can it be taken back.** —

### J3. A customer buys credit in an app store

**Where they are.** The app, a product sold in a store.

1. `POST /me/wallets/{id}/deposits` with `productKey` and no way → the deposit with `providerKey`, the store's product id and a `payload` (a secret text the app gives the store with the purchase). No payment is made.
2. The store's own sheet; the money is the store's business.
3. The app sends the store's receipt: `POST /me/wallets/{id}/deposits/{depositId}/confirm` (at most 16 384 characters). The instance asks the store, compares product and payload, credits, and then tells the store the purchase is used.
4. `PAID`; the app shows the new balance.

**Result.** Credited once per purchase, whoever sends the receipt how often.

**If, and else.**

| What is different                                        | Answer                                                                                                                                              | What the person sees         | What next                                                      |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------- |
| Not their deposit                                        | 404 `wallet.deposit_not_found`                                                                                                                      | —                            | —                                                              |
| A deposit paid at a gateway                              | 422 `wallet.deposit_not_by_receipt`                                                                                                                 | —                            | —                                                              |
| Confirmed before                                         | 200, the same                                                                                                                                       | Credited                     | —                                                              |
| Closed                                                   | 409 `wallet.deposit_closed`                                                                                                                         | Paid at the store, no credit | **Dead end**; support                                          |
| Provider gone, product gone or no longer sold at a store | 422 `wallet.receipt_provider_unavailable`                                                                                                           | Paid, no credit              | **Dead end** until an operator puts the product back           |
| The store's product id was changed meanwhile             | Credited: the store is asked about the id the deposit was opened with (F-170); a deposit opened before ids were kept reads the product as it is now | Credited                     | —                                                              |
| Store unreachable or does not know it yet                | 200, still `PENDING`                                                                                                                                | "Being checked"              | Send again; the app must keep the receipt                      |
| Receipt of another product or purchase                   | 422 `wallet.receipt_mismatch`                                                                                                                       | —                            | The right deposit                                              |
| The purchase credited another deposit                    | 409 `wallet.receipt_already_used`, or `SUPERSEDED` for a sibling                                                                                    | —                            | —                                                              |
| The store has refunded it                                | `FAILED` and 422 `wallet.receipt_refunded`                                                                                                          | —                            | Buy again                                                      |
| The app dies between paying and step 3                   | Nothing is known here                                                                                                                               | Paid, no credit              | The app asks the store for unfinished purchases and sends them |
| The store refuses the instance's credentials             | Operators told `wallet.receipt_provider_refused`                                                                                                    | Being checked                | —                                                              |

**What else changes.** `wallet.credited`. Operators are told when a store refuses.

**Order and time.** Credit first, "used" to the store after; a failure of the second is repaired later by a repeat.

**Can it be taken back.** By the store: J4.

### J4. A store takes the money back

**Where they are.** Nobody is looking: the daily re-check asks the stores about paid purchases of the last 30 days, at most 500 a run.

1. The store says "refunded". If the credit is still there, an entry takes it back, the deposit is `REVERSED`, operators are told `wallet.top_up_reversed`.
2. If it was spent: nothing is taken below zero. The wallet becomes `FROZEN`, the deposit stays `PAID` with the refund noted, operators are told `wallet.top_up_refund_uncovered` once.
3. The operator opens "Deposits": `GET /admin/wallet/deposits/?userId=…` (also by status, product, way, from, to; `GET /admin/wallet/deposits/count` with the same filters says how many, to an operator who speaks for the instance; others are 403 `wallet.instance_only`), then `GET /admin/wallet/deposits/{id}`, and goes to [the wallet desk](wallet-desk.md) to settle it by hand.

**Result.** Either square, or a frozen wallet with a debt nobody records.

**If, and else.**

| What is different                         | Answer                                                                                                                                                                                                    | What the person sees        | What next                             |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------- |
| Refunded at the **card gateway**          | Its `charge.refunded` notice takes the credit back, the whole or the same share; spent: the wallet is frozen and operators told once (F-163); a notice that names no amount changes nothing and is logged | The balance falls           | —                                     |
| Refunded at another gateway               | Nothing here: no notice reaches the deposit                                                                                                                                                               | Credit stays                | By hand                               |
| Disputed at the **card gateway**          | The payment is marked `payments.disputed`, then `payments.dispute_lost` if it is lost, and operators told each time (#338)                                                                                | Credit stays                | An operator decides, by an adjustment |
| Refund after 30 days                      | Never asked                                                                                                                                                                                               | Credit stays                | By hand                               |
| A store fails three times in a run        | Left until tomorrow                                                                                                                                                                                       | —                           | —                                     |
| Product's store id changed since          | The store is asked about the id the deposit was opened with (a deposit opened earlier uses the product's id as it is)                                                                                     | Nothing changes             | —                                     |
| Wallet unfrozen after an uncovered refund | Later reports answer "already"                                                                                                                                                                            | The debt is never collected | Adjust by hand                        |
| Operator without the permission           | 403                                                                                                                                                                                                       | No menu item                | —                                     |
| Unknown deposit                           | 404                                                                                                                                                                                                       | —                           | —                                     |

**What else changes.** No audit row: the system did it. The customer gets `wallet.debited` with the reversal.

**Order and time.** Longest unasked first. **Can it be taken back.** By an adjustment.

## Seen as a product

1. **Fixed (F-170):** src/services/wallet/wallet-top-up.service.ts — a deposit opened for a store product keeps the store's id for it (`wallet_deposits.provider_product_id`), and the receipt and the daily re-check ask the store about that. A deposit opened before this was kept has none stored and reads the product as it is now, as it always did.
2. **Found (checked):** src/services/wallet/top-up-refund-recheck.service.ts:91 — the same live id, or an empty text, is sent to the store in the daily check.
3. **Fixed (F-163):** src/services/payments/wallet-deposit-refund.decorator.ts — a refund the card gateway makes of a top-up (`charge.refunded`) takes the credit back, as the store's refund does: the whole refund reverses the deposit, a part reverses the same share (`wallet_deposits.reversed_minor` keeps what is taken back), a repeated or older notice takes nothing, and a credit already spent freezes the wallet and tells operators once. A dispute is not a refund and is still not acted on.
4. The uncovered refund leaves no debt: unfreezing forgives it (checked). Proposal: record what is owed and take it from the next credit, or at least show it on the wallet.
5. A refused or failed start (a 4xx, 502 or 500 by the gateway's kind) leaves a deposit the customer has no id of (checked); a refused one (400) is closed `FAILED`. Answer 201 with a failed payment instead.
6. **Partly fixed (#174):** a top-up paid by a redirect gateway is re-checked and closed at its window's end ([bank gateways](bank-gateways.md) J3); one paid by card (Stripe) still has no expiry of `PENDING`.
7. Free amounts have neither a minimum nor a maximum but the ledger's (checked); products have `wallet_top_up_min_price`.
8. The screen of deposits has no way to the payment but by copying the code; deep links would do.
9. "Closed" after paying at a store is the worst place for a person here. Let `CANCELLED` and `FAILED` be reopened by a valid unused receipt, as a gateway's late notice does.

10. **Fixed (F-646):** docs/payments.md now names only the wallet's ceiling as the record's refusal (`payments.apply_refused`), and docs/wallet.md says a frozen wallet still receives, which is what the ledger does.

## Operations told here

| Operation                                            | Journey | Scenario document                                                                             |
| ---------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `GET /wallet/top-up-products`                        | J1      | [scenario](../../endpoints/scenarios/wallet/GET_wallet_top_up_products.md)                    |
| `POST /me/wallets/{id}/deposits`                     | J1, J3  | [scenario](../../endpoints/scenarios/wallet/POST_me_wallets_id_deposits.md)                   |
| `GET /me/wallets/{id}/deposits`                      | J2      | [scenario](../../endpoints/scenarios/wallet/GET_me_wallets_id_deposits.md)                    |
| `GET /me/wallets/{id}/deposits/{depositId}`          | J1, J2  | [scenario](../../endpoints/scenarios/wallet/GET_me_wallets_id_deposits_depositId.md)          |
| `POST /me/wallets/{id}/deposits/{depositId}/confirm` | J3      | [scenario](../../endpoints/scenarios/wallet/POST_me_wallets_id_deposits_depositId_confirm.md) |
| `GET /admin/wallet/deposits/`                        | J4      | [scenario](../../endpoints/scenarios/admin/GET_admin_wallet_deposits.md)                      |
| `GET /admin/wallet/deposits/count`                   | J4      | [scenario](../../endpoints/scenarios/admin/GET_admin_wallet_deposits_count.md)                |
| `GET /admin/wallet/deposits/{id}`                    | J4      | [scenario](../../endpoints/scenarios/admin/GET_admin_wallet_deposits_id.md)                   |
