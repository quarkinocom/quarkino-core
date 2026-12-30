---
id: POST /me/wallets/{id}/deposits
auth: user
feature: wallet
test: test/endpoint/wallet/deposits.test.ts
dependsOn:
  - GET /me/wallets/
settings:
  - wallet_deposit_mode
i18n: n/a
notes: "🔴 A 201 here credits NOTHING. The wallet moves only on the provider's confirmation, keyed `deposit:<id>`. The load-bearing assertion is negative."
---

# POST /me/wallets/{id}/deposits — scenarios

- **Auth:** user · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/deposits.test.ts`

## 🔴 The most important assertion in this file is a negative one

This endpoint does not credit the wallet. It opens a `PENDING` deposit and a payment transaction and
returns a client secret; the balance moves only when the provider confirms, by webhook, keyed
`deposit:<id>`.

So S1 asserts the 201 **and** that the balance is still zero and no ledger entry exists. A test that
checked only the 201 would pass against an implementation that credited on intent — which is the
version of this endpoint that mints money for an abandoned checkout and lets the customer keep it.

**Measured:** inserting a credit at intent time turns S1 and S2 red, S1 with
`the top-up credited before it was paid: expected 25000 to be +0`.

The confirmation half — a confirmed payment credits exactly once, a redelivered webhook does not
double it, a failed payment never credits — is held by
`test/integration/wallet-deposit.test.ts`, which drives `handleStripeEvent` directly. Deliberately
not restated here: this is the endpoint's document and the webhook is a different door. Two tests of
one rule disagree the day the rule changes.

## Three refusals, three status codes, and they are not interchangeable

| Condition                       | Code | Why that one                                                                                  |
| ------------------------------- | ---- | --------------------------------------------------------------------------------------------- |
| wallet belongs to somebody else | 404  | the id is opaque; a 403 would confirm it to a guesser                                         |
| wallet is frozen                | 422  | it exists and is yours — hiding it would leave you unable to tell "not mine" from "suspended" |
| amount is zero or negative      | 400  | the value is refused before either wallet is read                                             |

Every refusal scenario also asserts that **nothing was opened**. A refusal that still wrote a
`PENDING` deposit leaves the customer a payment they cannot complete and the operator a row that
never resolves — and `WalletDeposit` rows are what a finance report counts.

## 🔴 A fixture note that cost this bundle a false positive

`PaymentTransaction.providerRef` is `@unique`. A Stripe double returning one constant intent id makes
the **second** deposit in any test 500 on a constraint violation, which reads exactly like "you
cannot start two top-ups". It is purely an artefact of the double; a real provider mints a new intent
every time. The fixture therefore returns `pi_dep_1`, `pi_dep_2`, … and says why.

Worth knowing beyond this file: any test that starts two payments needs distinct provider refs.

## Starting a top-up twice is not a conflict

S2 asserts two separate deposits, deliberately. A customer who abandoned the first payment must be
able to try again, so this endpoint has no idempotency of its own — the idempotency that matters is
on the **confirmation**, one layer down.

| #   | Given / When                                                    | Then                                                                                                                | Class              |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 a valid top-up on an active wallet                           | 201 with a client secret; a PENDING row; **balance still 0, no ledger entry**                                       | happy + round-trip |
| S2  | a second input — a different amount, same wallet                | 201; two separate PENDING deposits; still nothing credited                                                          | happy              |
| S3  | 🔴 another customer's wallet                                    | 404, and **no deposit opened**; their balance untouched                                                             | ownership          |
| S4  | an unknown wallet id                                            | the same 404; nothing opened                                                                                        | notfound           |
| S5  | 🔴 a frozen wallet                                              | **422**, not 404 — it exists and is yours; nothing opened                                                           | conflict           |
| S6  | amount 0, then −1                                               | refused; no deposit for nothing or for a negative                                                                   | validation         |
| S7  | an empty body; a string amount; a stray `currencyCode`          | 400 each; nothing opened                                                                                            | validation         |
| S8  | no cookie, then a garbage token                                 | 401 both; nothing opened                                                                                            | unauth             |
| S9  | a successful start                                              | `cache-control: private, no-store` — it carries a client secret                                                     | pii                |
| S10 | 🔴 the `wallet` feature off                                     | 404; nothing opened                                                                                                 | feature-gate       |
| S11 | 🔴 the same start twice with one `Idempotency-Key`              | 201 twice, the second replayed; **one deposit, one payment**; stored encrypted                                      | idempotency        |
| S12 | 🔴 an amount, no `methodKey`, and no payment method set up here | 422 `wallet.deposit_amount_unavailable` by `amountMinor`; the deposit and its attempt are closed, no gateway called | conflict           |
| S13 | the same, where another method could take the currency          | 422 `payments.method_required` by `methodKey`; nothing waits                                                        | validation         |
| S14 | a `methodKey` whose gateway was never set up                    | 422 `payments.method_unavailable` by `methodKey`; nothing waits                                                     | validation         |

S12 to S14 are in `test/endpoint/wallet/deposit-no-method.test.ts`, with the gateway's real client and no key.

## A top-up of a product (M80 T80.5)

The body is exactly one of `amountMinor` and `productKey`. A product is not paid for here: the
deposit is opened for the product's **credit**, and the answer carries the store's product id and a
`payload` for the client to hand the store with the purchase. The wallet is credited when the
receipt is confirmed (`POST /me/wallets/{id}/deposits/{depositId}/confirm`). These scenarios are in
`test/endpoint/wallet/top-up-products.test.ts`, with a probe module's store.

Which of the two an instance accepts is the `wallet_deposit_mode` setting: `free_amount` (the
default, what an instance did before products), `products` or `both`. A free amount also needs a
module that takes payments (`wallet.topUp.payment`, answered by commerce): without one it is 422
and nothing is opened (`test/integration/wallet-module.test.ts`).

| #   | Given / When                                                        | Then                                                                                     | Class              |
| --- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------ |
| S12 | 🔴 a product on sale                                                | 201 `PENDING` for the product's credit, with a payload; **balance 0, no payment opened** | happy + round-trip |
| S13 | the same product started twice                                      | two deposits, two different payloads                                                     | happy              |
| S14 | 🔴 a product switched off; one whose store nobody connects; unknown | the same 404 each; nothing opened                                                        | notfound           |
| S15 | a product in another currency than the wallet                       | 422; nothing opened                                                                      | conflict           |
| S16 | 🔴 an amount in `products` mode; a product in `free_amount` mode    | 422 each, nothing opened, no payment; `both` accepts the product                         | conflict           |
| S17 | both an amount and a product; neither; a malformed product key      | 400 each; nothing opened                                                                 | validation         |
| S18 | 🔴 somebody else's wallet; the owner's frozen wallet                | 404; 422; nothing opened                                                                 | ownership          |

## A product, or a free amount, through a payment method (M81 T81.9)

`methodKey` is the payment method the buyer chose. With `productKey` it buys the product by payment
and not at its store; with `amountMinor` it replaces the instance's default provider. The answer
then carries `payment` beside `deposit`: T81.8's session, whole, so a redirect, an offline method's
instructions and a card's client secret all arrive (until 2.0.0 only the last did).

### 🔴 Two amounts, and each case asserts both

A product credits one amount and costs another, in a currency of its own (D81.7). Every wallet test
before these pays in the currency it credits, so a line that read the wrong one of the two would
pass them all. The fixture is a product crediting 10,000 `TKN` (a unit the instance invented, with
no minor unit) for 50,000 `IRT`, and the three wrong readings are three different numbers: a
payment for 10,000, a payment in `TKN`, a credit of 50,000. S19 asserts the transaction is 50,000
`IRT` **and** the wallet gains 10,000 `TKN`; S21 confirms 5,000 `IRT`, then 10,000 `IRT`, then
50,000 `TKN`, and the wallet stays at 0 through all three.

The deposit records the price when it is opened. S22 edits the product afterwards and starts a
second attempt for the same deposit (`POST /me/payments`): it owes what the deposit recorded.

### Where the refusal comes from

| Condition                                                 | Answer                                 | Written                |
| --------------------------------------------------------- | -------------------------------------- | ---------------------- |
| the wallet is frozen, or not the caller's                 | 422 `wallet.frozen`, 404               | nothing                |
| the product is off, unknown, or sold by no way that works | 404 `wallet.top_up_product_not_found`  | nothing                |
| a method, and the product is not sold by payment          | 422 `wallet.top_up_method_unavailable` | nothing                |
| no method, and the product is sold only by payment        | 422 `wallet.top_up_method_required`    | nothing                |
| the method is not enabled, or cannot take the currency    | 422 `payments.*`                       | the deposit, CANCELLED |
| a module wraps `wallet.topUp.payment` and answers nothing | 422                                    | the deposit, CANCELLED |

The last two open a deposit before they can know, because what is owed is read from the deposit;
it is closed in the same request, so nothing waits for money nobody was asked for. An instance
without the payments module is the third row's 404 for a product sold only by payment: to a client
it is a product whose store is not connected (S27).

A deposit opened to be bought at a store is not payable by naming it to `POST /me/payments` (S24):
its kind answers "nothing owed", so a product that is not sold by payment cannot be bought by one.

These scenarios are in `test/endpoint/wallet/top-up-by-payment.test.ts`, on an instance of the
kernel, the wallet and payments with no shop. After every case the ledger is audited: no wallet's
counter differs from the sum of its entries.

| #   | Given / When                                                          | Then                                                                                                         | Class              |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------ |
| S19 | 🔴 10,000 TKN for 50,000 IRT, by a redirect method (T81.9 AC1)        | 201; the transaction is 50,000 IRT; the return credits **10,000 TKN once**, keyed `deposit:<id>`             | happy + round-trip |
| S20 | 🔴 the same by an offline method; approved twice; rejected (AC2)      | approval credits 10,000 once; rejection credits nothing and the deposit is `FAILED`                          | happy + round-trip |
| S21 | 🔴 the gateway confirms 5,000 IRT, 10,000 IRT, 50,000 TKN (AC3)       | nothing credited each time, the attempt flagged; 50,000 IRT then credits once                                | conflict           |
| S22 | 🔴 the price and the credit edited after the deposit was opened (AC4) | the open deposit is paid at 50,000 and credits 10,000; a new start is at the new numbers                     | round-trip         |
| S23 | 🔴 an `unlisted` product; an unknown key (AC5)                        | starts by its key; 404 `wallet.top_up_product_not_found`, nothing opened                                     | notfound           |
| S24 | 🔴 a product sold only at a store, with a method (AC8)                | 422 `wallet.top_up_method_unavailable`, nothing written; its receipt flow starts; its deposit is not payable | conflict           |
| S25 | a product sold both ways                                              | a method buys it by payment, none at its store                                                               | happy              |
| S26 | a product sold only by payment, without a method                      | 422 `wallet.top_up_method_required`; nothing opened                                                          | validation         |
| S27 | 🔴 the instance without payments (AC9)                                | not listed; 404 with or without a method; with a connected store, 422 for the method                         | notfound           |
| S28 | 🔴 a frozen wallet, by product and by amount (AC10)                   | 422 `wallet.frozen`; no deposit, no transaction, no gateway call                                             | conflict           |
| S29 | an unknown method; one that cannot take the price's currency          | 422; no transaction; the deposit `CANCELLED`                                                                 | validation         |
| S30 | 🔴 a free amount through a redirect method (AC12)                     | 201; `payment.next.redirectUrl`; paid in the wallet's currency; the return credits it                        | happy + round-trip |
| S31 | a free amount through a method that cannot take the wallet's currency | 422 `payments.currency_not_supported`; the deposit `CANCELLED`                                               | validation         |
| S32 | a module that answers `wallet.topUp.payment` with nothing             | 422 for an amount and for a product; both deposits `CANCELLED`                                               | conflict           |
| S33 | a product as the upgrade leaves it (AC11)                             | listed with the fields M80 answered, and starts at its store                                                 | happy              |
| R4  | `returnUrl` on an origin the organisation does not allow (#281)       | 422 `payments.return_url_not_allowed`, `fieldKeys.returnUrl`; no attempt; the deposit `CANCELLED`            | validation         |

**Not applicable:** `forbidden` (S3 is the refusal), `list`, `locale`, `pii` in the credential sense
(no user object in the body; S9 is the cache half), `ratelimit` (the `authenticated-write` tier).
Note S7's stray `currencyCode` is a security scenario wearing a validation label: a customer who
could name the currency could open a deposit denominated differently from the wallet it credits.

## `returnUrl` (#281)

The page a redirect gateway sends the payer back to, kept on the attempt. Accepted only on an origin
the instance allows: its `storefront_url`, or a line of `storefront_return_origins`.
Another is refused before any attempt is written and the deposit is closed `CANCELLED`. What the return does with it:
[`GET /payments/return/{providerKey}`](../payments/GET_payments_return_providerKey.md).
