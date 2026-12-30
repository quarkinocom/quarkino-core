# Customer wallet — store credit (M29 T29.17)

A **money-safe, multi-wallet** store-credit ledger. A customer may hold several
named wallets (one per currency, plus purpose-built ones); each is an append-only
ledger whose balance is **derived and drift-checked**, never a mutable counter.
The whole surface is gated by the `wallet` feature — turn it off and the panel,
the `/me/wallets` API, and the checkout wallet path all vanish.

## The invariants (why it can't leak)

- **Append-only ledger** (`WalletLedgerEntry`): every move is a `CREDIT`/`DEBIT`
  row, and each stores the balance it left (`balanceAfterMinor`).
  `Wallet.balanceMinor` is the materialised `ΣCREDIT − ΣDEBIT`. A write checks
  it against the entry that last set it (`Wallet.lastEntryId`), one row; when
  the two disagree the ledger is summed, and a counter that is not the sum
  stops the write (`wallet.balance_drift`). The full sum of every wallet is the
  reconciliation job's, not the write path's.
- **Per-wallet advisory lock** under READ COMMITTED: two concurrent spends can't
  both win, so a balance never goes negative (`wallet.insufficient_funds`, 409).
- **Idempotency keys everywhere**: a retried deposit, transfer, hold-settle or
  effect writes at most one row.
- **Holds**: available = `balanceMinor − Σ ACTIVE holds`. A checkout blocks funds
  with a hold before creating the order, and the order workflow settles or
  releases it — atomically, in the same transaction as the state change.

### The ceiling: where an amount stops (M81 T81.10)

Every amount the wallet stores is a signed 32-bit integer of a currency's minor units: an entry, a
hold, a deposit, a product's credit and its price, and a balance. None of them passes
**2,147,483,647**. An amount above it, and an amount that fits and would leave a balance above it,
are refused with **422 `wallet.amount_too_large`** before anything is written, at the one place
every entry is written (`appendEntryLocked`) and where a hold, a deposit and a product are checked.
A debit is never stopped by it. Until 2.0.0 the database refused the write instead, and the answer
was a 500.

A top-up is asked when its deposit is **opened**, which is before anybody pays: a deposit the
wallet could not be credited with is not started. A balance that grows between the start and the
confirmation is still stopped at the ledger: the credit and the payment's status are one
transaction, so the payment is not settled and its attempt stays open, for an operator to resolve
by hand. Whoever reported the confirmation (a gateway's webhook, the browser's return) is answered
with the same 422.

What the ceiling is worth depends on the unit. In a currency with two decimals it is 21,474,836.47;
in one with none it is 2,147,483,647 whole units. **A unit an instance invents sets its own
ceiling**: a balance counted in a unit worth a millionth of a dollar tops out near 2,147 dollars. A
project that sells credit in very small units chooses the unit with this in mind, or prices in a
larger one. Widening the columns to 64 bits is recorded as an idea (IDEA-81.1) and is not done: it
rewrites the ledger's largest tables.

**The shop's money has the same ceiling** (B2), and the same constant
(`src/lib/money/amount-ceiling.ts`). An order's subtotal, shipping, tax and total, a line's price, an
authored price and a shipping rate are 32-bit columns too, and past 2,147,483,647 they are refused
with **422 `money.amount_too_large`** where they are written: a price or a rate on its field, a cart
when the piece that would pass it is added, a checkout or an order-desk draft when its total, shipping
or tax would. Before, the database refused and the answer was a 500.

## Customer API (`/me/wallets`, feature-gated)

| Method & path                                      | What it does                                                            |
| -------------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /me/wallets`                                  | The customer's wallets with balances (auto-provisioned on read).        |
| `GET /me/wallets/:id`                              | One wallet + recent history.                                            |
| `POST /me/wallets/:id/deposits`                    | Start a top-up, of an amount or of a product: see below.                |
| `POST /me/wallets/:id/deposits/:depositId/confirm` | Confirm a product top-up with the store's receipt.                      |
| `GET /me/wallets/:id/deposits`                     | The purchase history: every deposit, newest first, by cursor (T81.10).  |
| `GET /me/wallets/:id/deposits/:depositId`          | One deposit: its state, both amounts, how it was paid, a refusal's why. |
| `POST /me/wallets/:id/transfers`                   | Move funds to another own wallet; converts across currencies (T29.17e). |

**Pay with credit** at checkout (`useWallet`/`walletId`): a hold blocks
`min(available, total)` before the order is created; the card is charged only for
`total − walletApplied`; a fully-covered order settles with no PaymentIntent.
Refunds return the credit portion; cashback (a sale rule) credits a percent of
the **net** paid, once, on a configured state.

**Deposits (T29.17d)** ride the payment-provider seam: a PENDING `WalletDeposit`
plus a `PaymentTransaction` (`relatedType: "wallet_deposit"`); the provider's
confirmation (Stripe webhook or the generic payment webhook) credits the wallet
**once**, idempotently by `deposit:<id>`. A failed payment never credits.

### A top-up bought as a product (M80 T80.5)

A free amount is one way to top a wallet up. The other is a **top-up product**: a fixed amount of
credit sold somewhere the server does not control (an app store, a carrier, a voucher desk), and
confirmed by the receipt the buyer comes back with.

Which of the two an instance accepts is the `wallet_deposit_mode` setting:

| `wallet_deposit_mode`   | `POST /me/wallets/:id/deposits` accepts                          |
| ----------------------- | ---------------------------------------------------------------- |
| `free_amount` (default) | `{ "amountMinor": 25000 }`: what an instance did before products |
| `products`              | `{ "productKey": "coins_100" }`                                  |
| `both`                  | either, and never both in one request                            |

`GET /wallet/top-up-products` (public) answers the mode and the products on sale.

The flow of a product:

1. `POST /me/wallets/:id/deposits` with `{ productKey }` opens a PENDING deposit for the product's
   **credit** and answers `providerProductId` (what to ask the store for) and a `payload`.
2. The client buys that product at the store, handing it the `payload`.
3. `POST /me/wallets/:id/deposits/:depositId/confirm` with `{ receipt }`. The receipt is taken to
   the product's receipt provider, and what the **store** says decides. `PAID`: the wallet was
   credited, once. `PENDING`: the store does not know the purchase yet; send it again.

What holds, whatever the client sends:

- A client's word is not a payment. An unknown receipt credits nothing.
- One purchase credits one deposit. A hash of the provider and the store's purchase id is written
  under a unique index before the credit, so the same receipt on a second deposit is 409, and the
  same receipt on the same deposit answers `PAID` again and writes nothing.
- A receipt is for the product and the deposit it was bought for: another product is 422, and so is
  another person's payload. The one exception is the same person starting the same product twice
  and paying once: the deposit confirmed is credited and the other is closed `SUPERSEDED`.
- The receipt is never logged, and is stored only where it is the store's one name for the purchase
  (Cafe Bazaar, below).

**Connecting a store.** One store ships with the wallet (Cafe Bazaar, below). Any other is a
module's job: it declares a receipt provider in the `wallet.topUp.receiptProvider` slot:

```ts
import { defineReceiptProvider, reportTopUpRefund } from "../wallet/public/index.js";

export const myStore = defineReceiptProvider({
  key: "my_store",
  label: "My store",
  // Ask the store's own API. Answer what IT says: purchased, consumed, refunded or unknown.
  verifyReceipt: async ({ productId, receipt, payload }) => {
    const purchase = await storeApi.lookUp(productId, receipt);
    if (!purchase) return { state: "unknown" };
    return {
      state: purchase.refunded ? "refunded" : "purchased",
      purchaseId: purchase.orderId,
      productId: purchase.sku,
      payload: purchase.developerPayload,
    };
  },
  // Optional: tell the store the purchase was used, where it asks for that.
  acknowledgeReceipt: ({ productId, receipt }) => storeApi.consume(productId, receipt),
  // Optional: whether the store is connected. While false, nothing is sold through it.
  isConfigured: () => storeApi.hasCredentials(),
  // Optional: for a store that reports a refund only when asked. The wallet asks daily about
  // each top-up of the last thirty days, and a `refunded` answer takes the credit back, once.
  recheckPurchase: ({ productId, purchaseId }) => storeApi.lookUpAgain(productId, purchaseId),
});
// in the module's definition: contributes: { strategies: [myStore] }
```

A product is switched on only while a composed module declares its provider and that provider says
it is connected, and is listed publicly and can start a deposit only under the same condition. The
wallet's own provider (`none`) knows no store and answers `unknown` to everything.

### Cafe Bazaar (M80 T80.13)

The provider `cafebazaar` is declared in every instance and connected in the ones that save its two
settings (group `wallet`):

| Setting                          | What it is                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `wallet_cafebazaar_package_name` | The app's package name, as published.                                                                  |
| `wallet_cafebazaar_api_secret`   | The key the store's developer panel issues for that app. Stored encrypted; clearing it disconnects it. |

A top-up product names `providerKey: "cafebazaar"` and, as `providerProductId`, the product's SKU at
the store. The client hands the deposit's `payload` to the store as the purchase's developer
payload, and sends the purchase token as `receipt`.

What is used of the store's developer API (`https://pardakht.cafebazaar.ir/devapi/v2/api`, read
2026-10-11, the method its documentation calls the new one, with the key in the
`CAFEBAZAAR-PISHKHAN-API-SECRET` header):

| Call                                                     | Used for                                                    |
| -------------------------------------------------------- | ----------------------------------------------------------- |
| `GET /validate/{package}/inapp/{sku}/purchases/{token}/` | the confirm, and the daily re-check of the last thirty days |
| `POST /consume/{package}/purchases/` with `{ token }`    | after the credit, so the product can be bought again        |

| The store answers                          | The wallet does                                                              |
| ------------------------------------------ | ---------------------------------------------------------------------------- |
| `purchaseState: 0`, `consumptionState: 1`  | credits, once (`purchased`)                                                  |
| `purchaseState: 0`, `consumptionState: 0`  | credits, once (`consumed`: the client's SDK consumed it first)               |
| `purchaseState: 1`                         | closes the deposit, or takes a credit back (`refunded`)                      |
| 404 (no such purchase, product or package) | nothing; the deposit stays `PENDING`                                         |
| 401 or 403                                 | nothing; an operator is told (`wallet.receipt_provider_refused`), once a day |
| anything else, or no answer                | nothing; the deposit stays `PENDING` and the receipt can be sent again       |

The purchase token is the only name the store has for a purchase, so it is kept as the deposit's
purchase id and is what the re-check asks about. It opens nothing without the instance's key. Neither
the token nor the key is written to a log, and of the store's error body only its documented codes
are kept.

Not used: the older OAuth method (client id, client secret and a refresh token), subscriptions, and
the store's own refund call. Not yet verified against a real purchase: the store publishes no
sandbox, so the first real purchase on an instance is the check.

### A product bought through a payment method (M81 T81.9)

A store's receipt is one way a product is sold. The other is a **payment method** the instance takes
the money through itself: a gateway, or a transfer whose receipt an operator approves. A product is
sold at a store (`providerKey` and `providerProductId`), by payment (`soldByPayment`), or both, and
by at least one before it can be switched on.

What is paid and what is credited are two amounts, each in its own currency: `creditMinor` in
`currencyCode` reaches the wallet, and `priceMinor` in `priceCurrencyCode` is what the buyer pays.
So an instance sells 10,000 of a unit it invented for 50,000 of the currency its gateway takes, and
the wallet's currency does not have to be one a payment method can take.

1. `POST /me/wallets/:id/deposits` with `{ productKey, methodKey }`. `methodKey` is a payment
   method's key (`GET /payments/methods`). The wallet opens a PENDING deposit for the product's
   credit, records the price on it, and asks `wallet.topUp.payment` to start a payment for it.
2. The answer carries `deposit` and `payment`: the payment's amount and currency (the **price**),
   its tracking code, and `payment.next`, which says how the buyer finishes: `redirect` (send the
   browser to `redirectUrl`), `offline` (pay as `instructions` say, then send the receipt with
   `POST /me/payments/:id/receipt`), `client_secret` or `relay`.
3. The confirmation (the gateway's return or webhook, or the operator's approval) is compared with
   the payment's amount and currency (`docs/payments.md`), and credits the deposit's `amountMinor`,
   once, by `deposit:<id>`. A refusal or a rejection closes the deposit `FAILED` and credits nothing.

What holds:

- The payment is for the price **the deposit recorded** when it was opened. A price or a credit
  edited afterwards reaches only deposits opened after the edit.
- A product that is not sold by payment is not bought by one: `{ productKey, methodKey }` for it is
  422 `wallet.top_up_method_unavailable`, and its store deposit is not payable through
  `POST /me/payments` either. A product sold only by payment needs the method: 422
  `wallet.top_up_method_required` without one.
- A method that is not enabled, or cannot take the price's currency, is 422 before a payment is
  written, and the deposit opened for it is closed `CANCELLED`.
- On an instance without the payments module nobody answers `wallet.topUp.payment`: a product sold
  only by payment is not listed and cannot be started, like a product whose store is not connected.
- A frozen wallet is refused before anything is written.

**`unlisted`.** A product's `visibility` is `listed` or `unlisted`. An unlisted product is absent
from `GET /wallet/top-up-products` and is bought by its key like any other: a sale an operator
arranges, by a link that carries the key. It is not a secret: anybody who knows the key can buy it.

**A floor under the price.** The setting `wallet_top_up_min_price` is a JSON map of the price's
currency to minor units (`{"IRT": 50000}`; empty by default). A product created or edited to a price
under its currency's floor is 422 `wallet.top_up_price_below_minimum`. A currency the map does not
name has no floor, and so does everything when the value cannot be read as such a map.

**What the list answers.** Each product: `key`, `title` and `description` (in the language of the
request; translatable as `walletTopUpProduct`), `creditMinor`, `currencyCode`, `priceMinor`,
`priceCurrencyCode`, and `sales`, the ways it can be bought now:
`{ receipt?: { providerKey, providerProductId }, payment: boolean }`. `providerKey` and
`providerProductId` are also answered where M80 put them before M81, a shape no release carried
(`none` for a product with no store).

**A free amount takes a method too.** `{ amountMinor, methodKey }` pays a free amount through that
method in place of the default provider, and the answer carries the same `payment`. A free amount
is paid in the wallet's own currency, so the method has to take it; a product removes that limit.

**A refund the store reports later** is the provider's module's to pass on, from wherever the
store tells it (a webhook, a poll): `reportTopUpRefund({ providerKey, purchaseId })`. A provider
that implements `recheckPurchase` needs no code for it: the wallet's daily re-check asks and reports. The credit is
debited again as a `deposit_reversal` entry and the deposit is `REVERSED`. Where the money was
already spent nothing is taken below zero: the wallet is **frozen** and left for an operator. An
operator is told once in both cases (`wallet.top_up_reversed`, `wallet.top_up_refund_uncovered`).

**A free amount needs a payment path**, and the wallet has none. The route opens the deposit and
asks `wallet.topUp.payment` to start a payment for it; the payments module answers. On an instance
without a module that answers, a free amount is 422 `wallet.deposit_amount_unavailable` and nothing
is opened. Where the module answers and no gateway is set up, the answer is the same and the deposit is
closed; where another method could take the money it is 422 `payments.method_required`.

**Transfers & conversion (T29.17e)**: same-currency is a value-conserving
transfer; different currencies convert at the exchange rate in effect,
snapshotting the rate + the `wallet_conversion_fee_percent` fee onto both ledger
legs. The source can never overdraw; a missing rate is refused.

### What a person bought (M81 T81.10)

`GET /me/wallets/{id}/deposits` is a purchase history, read by cursor (`cursor`, `limit`), newest
first, narrowed by `status`; `GET /me/wallets/{id}/deposits/{depositId}` is one of them. Both are
`experimental`. A deposit answers:

| Field                             | What it is                                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`                          | `PENDING`, `PAID`, `FAILED`, `CANCELLED`, `SUPERSEDED` (its receipt was credited on another deposit), `REVERSED` (credited, then refunded). |
| `amountMinor`, `currencyCode`     | What is credited, in the wallet's currency.                                                                                                 |
| `priceMinor`, `priceCurrencyCode` | What is paid: a product's price in its own currency, or the amount itself for a free amount.                                                |
| `product`                         | `{ key, title }` **as they were when the deposit was opened**, or `null`. A product renamed or repriced since does not rewrite the history. |
| `paidBy`                          | `{ kind: "store", providerKey }`, or `{ kind: "method", key, label }` for a payment method; `null` where no payment was started.            |
| `payment`                         | The latest payment's `trackingCode` and its own `status` (`CLAIMED`: a receipt waiting to be read). `null` for a store's purchase.          |
| `rejectReason`                    | What an operator told the payer when refusing the payment. Never a gateway's own failure text.                                              |
| `entryId`, `createdAt`, `paidAt`  | The ledger entry that credited it, and the two times.                                                                                       |

The product's key and title and the payment method's key are kept on the deposit
(`product_key`, `product_title`, `payment_method_key`). The payment itself is not the wallet's row:
its tracking code, its status, the method's name and a refusal's reason are asked of whoever took
it, through **`wallet.deposit.payments`**, once for a page of deposits. The wallet answers with
none; the payments module answers from its ledger with the latest attempt of each deposit. On an
instance without it a deposit still shows what the wallet holds: the method's key with
`label: null`, and `payment: null`.

Somebody else's wallet is 404 `wallet.not_found`, and a deposit is looked for inside the wallet the
path names: one's own deposit under another person's wallet is 404 too.

### The statement (M80 T80.4)

Three reads beside `GET /me/wallets/{id}`, for a client that shows a statement, and the same three
under `/admin/wallets/{id}` for staff (`users.view`):

| Method & path                            | What it answers                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `GET /me/wallets/{id}/entries`           | The entries, newest first, **by cursor** (`cursor`, `limit`), narrowed by `kind`, `from` and `to`.  |
| `GET /me/wallets/{id}/entries/{entryId}` | One entry: its `code`, kind, direction, amount, the balance it left, and the record it is about.    |
| `GET /me/wallets/{id}/summary?from=&to=` | Per kind and direction, the count and the total of a range, and the balance before it and after it. |

The list is in the order entries were written (`code`), not the order of their timestamps, so an
entry written while a client pages is never skipped and never repeated. `from` is inclusive and `to`
exclusive, both instants. A `kind` nobody declares is refused (`wallet.unknown_kind`) rather than
answered with an empty page. The summary's totals are those of the entries the list answers for the
same range.

**An entry's `reason` is told in the reader's language where the words are the system's own** (a
top-up, a refunded one, a transfer, a conversion, an account merge, a checkout), here and in
`GET /me/wallets/{id}`, at both doors. The ledger keeps the English words it was written with and is
never rewritten: `WALLET_ENTRY_REASON` (`src/modules/wallet/public/entry-reasons.ts`) is the closed
list of them, each with its message, and `tellEntryReason` reads one. An operator's reason, and any
other a module writes, is answered as it was written.

## The contract for another module (`walletApi`, experimental since 2.0.0)

A module that is not the wallet adds to a balance and takes from it through one object,
`walletApi`, exported from `src/modules/wallet/public/`. It declares `dependsOn: ["wallet"]`, and
`deps:check` refuses an import of anything else under the wallet. The contract is `experimental`
(`docs/extension-points.md` says what that promises): it may change in a minor release, with an
upgrade note.

| Function                                            | What it does                                                                                        |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `charge(input)`                                     | Takes money, or refuses with `wallet.insufficient_funds`.                                           |
| `credit(input)`                                     | Gives money, opening the person's wallet in that currency when they have none.                      |
| `refundCharge({ idempotencyKey, kind })`            | Gives back exactly what the charge with that key took: once, however often it is asked.             |
| `hold(input)`                                       | Sets money aside without spending it.                                                               |
| `capture(holdId, { amountMinor? })`                 | Spends what a hold set aside, or a part of it; the rest is free again.                              |
| `release(holdId)`                                   | Gives a hold back.                                                                                  |
| `withCharge(input, work, { timeoutMs })`            | Holds, runs `work`, captures when it resolves, releases when it throws or outlives its time.        |
| `chargeInTx(tx, …)`, `creditInTx(tx, …)`, and so on | The same, inside the caller's transaction: its own row and the entry commit together or not at all. |

**`chargeInTx(tx, input)`** is the call for a charge with no outside work to wait for. `tx` is the
caller's Prisma transaction client (`prisma.$transaction(async (tx) => …)`), `input` is the same as
`charge`'s, and it answers the entry (`created`, `walletId`, and so on). The caller's own row and
the debit are one commit: a throw anywhere in the callback leaves neither. Nothing is held, so use
`withCharge` instead when a slow or fallible call stands between the request and the answer. An
example is in [the guide, step 10](building-a-project.md#10-charging-the-wallet-for-a-call).

Every `input` has the same six fields, and none of them is optional:

- `owner: { userId }`. A module names the person, never a wallet it was handed. `walletId` may be
  added where a person has several wallets in a currency and chose one; it is checked against the
  owner.
- `currencyCode` and `amountMinor`, a positive integer in the currency's minor unit.
- `kind`: a kind of entry the module **declared**. An entry of a kind nobody declared is refused
  with `wallet.unknown_kind`, and two modules declaring one key do not compose.
- `reference: { type, id }`: the module's own record the movement is about. Indexed, so the module
  can find the entries of one of its records.
- `idempotencyKey`: what makes a repeat the same request. The same key again writes nothing and
  answers with the first entry (`created: false`); the same key with another amount is
  `wallet.idempotency_mismatch`. Keys are unique across the whole ledger, so a module begins its
  keys with its own name.

The shop uses this contract and no other door: its checkout holds, an order's workflow captures or
releases, and a refund or cashback is a credit. A capture may name another record than the hold
did (`reference`), as a hold placed for a basket pays the order the basket became.
`findHold(idempotencyKey)` answers with the hold a key placed, whatever became of it.

A frozen wallet gives nothing out (`wallet.frozen`) and still receives. A person with no wallet in
the currency cannot be charged (`wallet.no_wallet`).

### A worked example: a call that costs something

A module sells a lookup. It declares the two kinds of entry it writes, in its definition:

```ts
import { defineWalletEntryKind, walletApi } from "../wallet/public/index.js";

const LOOKUP = defineWalletEntryKind({
  key: "lookup_fee",
  label: "Lookup",
  direction: "debit",
  labelKey: "lookups.kind.fee",
});

export default defineModule({
  id: "lookups",
  dependsOn: ["wallet"],
  contributes: { strategies: [LOOKUP] },
  // …
});
```

And where the lookup is made, the price is held, the provider is called, and the money is taken
only if the call answered:

```ts
const result = await walletApi.withCharge(
  {
    owner: { userId },
    currencyCode: "IRR",
    amountMinor: price,
    kind: "lookup_fee",
    reference: { type: "lookup", id: lookup.id },
    idempotencyKey: `lookups:${lookup.id}`,
  },
  () => provider.find(query),
  { timeoutMs: 15_000 },
);
```

If `provider.find` throws, the hold is released and the caller sees the provider's own error. If it
takes longer than fifteen seconds, the hold is released, the caller gets `wallet.charge_timed_out`,
and an answer that arrives afterwards takes nothing. The work runs outside any transaction, which
is why the money is held rather than taken first: a process that dies in the middle leaves a hold,
not a debit nobody can explain.

One key is one run: a second `withCharge` under a key whose hold exists is refused
(`wallet.charge_in_progress` while it is active, `wallet.hold_not_active` once it is resolved),
because it could not be answered with the first run's result.

### Two questions a project answers for the wallet

Both are calls a module wraps (`decorators` in its definition), and both have the wallet's own
answer where nobody wraps them.

- **`wallet.charge.guard`**: whether a charge may be made at all. Asked for every `charge` and
  `hold` made through `walletApi`, before the wallet is locked and before the funds check, with the
  person, the wallet, the amount, the kind and the reference. The wallet allows everything. A module
  with a limit per day, a service that is switched off or an account under review throws its own
  error with its own key; the caller sees that error and nothing is written. A repeat of a movement
  that was already made is not asked about, and neither is a credit or a capture.
- **`wallet.provision.plan`**: which wallets a new account is given. The wallet answers with its
  two settings (one wallet per currency in `wallet_auto_currencies`, none when
  `wallet_auto_provision` is off). A module answers with its own list, or adds to the wallet's.

A third is answered by whoever takes payments, and is described with the purchase history above:
**`wallet.deposit.payments`**, the latest payment of each of a page of deposits. A module that takes
a top-up's payment itself, in place of the payments module, wraps it so that its payments are shown.

```ts
const dailyLimit = defineDecorator(WALLET_CHARGE_GUARD, {
  key: "lookups.daily-limit",
  order: 100,
  decorate: (inner) => async (charge) => {
    await inner(charge);
    if ((await spentToday(charge.userId)) + charge.amountMinor > LIMIT) {
      throw new ConflictError({ messageKey: "lookups.daily_limit_reached" });
    }
  },
});
```

### What the wallet says happened

Two domain events, delivered after the transaction that stated them has committed
(`eventHandlers` in a module's definition):

- **`wallet.entry.appended`**: an entry was written, whoever wrote it. The payload has the entry,
  the wallet, the person, the direction, the amount, the kind, the balance it left and the
  reference. A repeat of a movement that was already made states nothing.
- **`wallet.hold.expired`**: a hold nobody resolved was given back by the sweep. The module whose
  record the reference names reacts to this to mark that record as not paid for.

### A hold nobody resolved, and the daily audit

A hold placed through `walletApi` is good until a time: `wallet_hold_max_age_minutes` (60) from when
it was placed, or what the caller says (`hold(input, { expiresInMs })`), and for `withCharge` never
less than the work's own timeout. Every five minutes a sweep releases the holds whose time is up,
states `wallet.hold.expired`, and tells an operator (`wallet.hold_expired`) with the record the hold
was for: an expired hold is a call whose outcome nobody recorded. A hold with no expiry
(`expiresInMs: null`) is its owner's to resolve and is never swept.

A hold placed before the record that will resolve it exists keeps its expiry until that record is
written, and loses it in the same transaction: `walletApi.keepOpenInTx(tx, holdId)`. Checkout does
this. Its hold is placed with the wallet's expiry, and the order takes it onto its own clock when
the order is created, so an unpaid order's hold waits as long as the order does, and a checkout
that died before its order existed strands nothing: the sweep gives the hold back. When the sweep
got there first the call refuses with `wallet.hold_not_active` and the caller's record is not written.

Once a day every wallet's stored balance is compared with the sum of its entries and with the
balance its last entry left. A mismatch is logged and an operator is told
(`wallet.reconciliation_mismatch`); nothing is frozen or corrected by the job. Both jobs run
whether or not the `wallet` feature is on: the money is still owed to its owners.

### When two accounts become one (M81 T81.12)

A merge of two accounts ([`identities.md`](identities.md#one-account-from-two)) runs the wallet's
step, `wallet.balances`, inside the merge's transaction. For each wallet of the absorbed account its
whole balance moves to the survivor's default wallet of the same currency as a pair of entries of two
kinds, `ACCOUNT_MERGE_OUT` (a debit) and `ACCOUNT_MERGE_IN` (a credit), under one idempotency key
(`account-merge:<walletId>`), each naming the other wallet as its counterparty. A balance moves only
through the ledger here too, so value is conserved per currency and both ledgers still explain their
balances: the drift guard and the daily reconciliation pass for both.

- **Nothing in a ledger is re-pointed.** The absorbed account's wallets stay its own, at zero, with
  their history.
- **Deposits follow the money.** A top-up of the absorbed account is moved to the wallet its balance
  went to: one still being paid credits the survivor, and one a store later reports refunded is taken
  back from the balance that holds its credit.
- **An active hold, or a frozen wallet, on the absorbed account's side stops the merge**
  (`account.merge_blocked`, `wallet_hold` or `wallet_frozen`), and nothing at all was changed. A
  frozen wallet of the survivor does not: a credit still lands in one.
- Where the survivor has no wallet of a currency it is given one, as its default.
- The step runs whether or not the `wallet` feature is on.

## Admin API (`/admin/wallets`, `users:manage`)

Store credit can only be **minted by staff**, and every mutation is audited.

| Method & path                    | What it does                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/wallets?userId=`     | A customer's wallets. Without `userId`, every wallet, for an operator who speaks for the instance. |
| `GET /admin/wallets/:id`         | One wallet + history (no owner check).                                                             |
| `POST /admin/wallets`            | Open a named wallet for a customer.                                                                |
| `POST /admin/wallets/:id/status` | Freeze / reactivate (a frozen wallet takes no spend, but credits still land).                      |
| `POST /admin/wallets/:id/adjust` | Credit/debit with a **mandatory reason** (audited); the ledger's funds check still applies.        |
| `POST /admin/wallets/backfill`   | Provision auto-wallets for all existing users (a one-off after enabling the module).               |

**Every wallet's deposits** (`/admin/wallet/deposits`, M81 T81.10, `experimental`):
`GET /admin/wallet/deposits` lists the deposits of the whole instance, newest first, by cursor, and
`GET /admin/wallet/deposits/{id}` reads one. `GET /admin/wallets` needed a `userId`, so until 2.0.0
a deposit could be found only by somebody who knew whose it was. A row is what its owner reads,
and `userId`. Filters: `status`, `userId`, `productKey` (the key the product had then), `method`
(the payment method's key; a store is not one, and a deposit opened before 2.0.0 recorded none),
and the instants `from` (inclusive) and `to` (exclusive) it was opened between. The permissions are
its own, `wallet_deposits.list` and `wallet_deposits.view`: the capability
**`wallet_deposits:view`** grants the two and nothing else, for a desk that finds a top-up without
the right to open accounts, and `users:manage` and `users:read` reach them read-only. It is
registered unassigned: no role holds it until an operator grants it. The wallet is instance-wide,
so the list is not narrowed by an organisation.

**Top-up products** (`/admin/wallet/top-up-products`, the `wallet_top_up_products` permissions,
which `settings:manage` carries): list, create, read and change. A product has a `key` (what a
client names it by), a `title` and a `description`, `creditMinor` in `currencyCode` (what reaches
the wallet), `priceMinor` in `priceCurrencyCode` (what the buyer pays: at a store for display and
reports, never trusted as what was paid; by a payment method the amount the payment is for), the
ways it is sold (`providerKey` and `providerProductId` for a store, `soldByPayment` for a payment
method), and a `visibility`. The key and the credit's currency do not change, and there is no
delete: a deposit points at the product it bought, so a product is switched off. Every write is
audited with the credit and the price it left. `providerAvailable` and `paymentAvailable` say which
of its ways would work now.

Auto-provisioning (settings `wallet_auto_provision` / `wallet_auto_currencies`)
gives a new user their default wallet at registration; a lazy ensure on every
read is the backstop, and the backfill sweep is for users who predate the module.

## Configuration

The **wallet sale panel** (feature-gated, `orders:manage`) carries the commercial
switches: `wallet_usable_at_checkout`, `wallet_refundable`, cashback
(enabled/percent/state) and `wallet_conversion_fee_percent`.

_Wallet notifications (deposit paid, transfer received) land with the rest of the
commerce notifications in T29.18._
