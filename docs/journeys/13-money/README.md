# Payments, wallets and memberships

Everything in which money arrives, is kept, or buys time. A **payment** is one attempt by one person to pay for one record. A **wallet** is store credit: a ledger a person spends from and tops up. A **membership** is a period of access bought once and, if its holder agrees twice (keep my card, charge it), renewed by the system. The folder also holds the doors through which other machines speak to the instance: gateways, carriers, messengers and message providers.

## Who takes part

| Who                                                | What they do here                                                                                                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visitor                                            | Sees the ways to pay, the top-up products and the membership plans. Pays nothing without an account, except an order as a guest (12-buying).       |
| Signed-in customer                                 | Starts and cancels payments, hands in a receipt, reads and moves their own credit, tops up, reads memberships, keeps and removes cards.            |
| Back-office reviewer                               | Works "Payments to review". Needs `payments.list` / `payments.process` (capability `payments:review`), or the own permission of the record's kind. |
| Order desk                                         | The same queue, only for orders: `orders.list` to read, `orders.create` to decide.                                                                 |
| Operator with `settings:manage`                    | Payment methods, top-up products, membership plans.                                                                                                |
| Operator with `users:manage` / `users:read`        | Wallets, deposits.                                                                                                                                 |
| Operator with `wallet_adjust:manage`               | Gives or takes credit by hand. No role but the full ones holds it by default.                                                                      |
| Operator with `subscriptions:manage`               | Reads every membership; grants and revokes on a customer's page (09-catalogue, not here).                                                          |
| The gateway, the store, the carrier, the messenger | Signed notices, at any time, in any order, more than once.                                                                                         |
| The system                                         | Hold sweep (5 minutes), membership sweep (hourly), wallet reconciliation (daily), store refund re-check (daily).                                   |

## The map

```mermaid
flowchart TD
  PM["Payment methods"] --> PAY["Paying for a record"]
  PAY -->|"online"| GW["Notices from outside"]
  PAY -->|"a redirecting bank"| BANK["Bank gateways"]
  BANK -->|"the payer posted back, verified"| SET
  PAY -->|"offline receipt"| REV["Payment review"]
  GW --> SET{"One settlement"}
  REV --> SET
  SET -->|"order"| ORD["12-buying and 11-order-desk"]
  SET -->|"wallet_deposit"| TOP["Topping up"]
  TPP["Top-up products"] --> TOP
  TOP --> WAL["Own wallets"]
  WAL -->|"spend, hold"| ORD
  DESK["Wallet desk"] --> WAL
  ORD -->|"a plan line was paid"| MEM["Memberships and renewal"]
  PLAN["Membership plans"] --> MEM
  MEM -->|"charges the kept card"| GW2["Card gateway, with no payment row"]
  OTHER["Carrier, chat and message-receipt notices"] --> GW
```

## The states its records move through

| Record                     | States                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment attempt            | `PENDING` → `CLAIMED` (a receipt was handed in) → `CONFIRMED`, `FAILED` or `CANCELLED`. A gateway's later confirmation may still take `FAILED` or `CANCELLED` to `CONFIRMED`; an operator's may not. There is no "expired" state: a redirect gateway's attempt still `PENDING` when the re-check's window ends (30 min, Asan Pardakht 24 h) becomes `FAILED` with a reason (#174). |
| Payment attempt, set aside | One flag at a time: `payments.amount_mismatch`, `payments.kind_undeclared`, `payments.not_applied`, `payments.apply_refused`, `payments.follow_up_failed`, `payments.charge_reused`, `payments.second_charge` [src/services/payments/payment-settlement.service.ts].                                                                                                               |
| Top-up (wallet deposit)    | `PENDING` → `PAID`, `FAILED`, `CANCELLED`, `SUPERSEDED`; `PAID` → `REVERSED` when a store takes the money back.                                                                                                                                                                                                                                                                    |
| Wallet                     | `ACTIVE` and `FROZEN`, both ways. Frozen: nothing is spent, moved or started; credit still lands.                                                                                                                                                                                                                                                                                  |
| Wallet hold                | Active → captured, released or expired by the sweep.                                                                                                                                                                                                                                                                                                                               |
| Membership                 | `PENDING`, `ACTIVE`, `SUSPENDED`, `EXPIRED`, `CANCELLED`. **Grace** is not a state: it is `ACTIVE` with `graceEndsAt` set.                                                                                                                                                                                                                                                         |
| Kept card (mandate)        | `ACTIVE` → `REVOKED` (by its owner) or `UNUSABLE` (a hard decline).                                                                                                                                                                                                                                                                                                                |
| Renewal charge             | No outcome yet → `SUCCEEDED`, `SOFT_DECLINE`, `HARD_DECLINE`, `AUTHENTICATION_REQUIRED`, `ERROR`.                                                                                                                                                                                                                                                                                  |

## Rules that hold everywhere here

- **The amount never comes from the client.** A payment asks the record what is owed; a top-up by product takes the product's price; a renewal takes the price in force now.
- **Amounts are whole minor units** with a currency code beside them. A screen formats them; nothing here answers a formatted price.
- **Money that arrived is written down even when nobody can use it**: it is confirmed and flagged, and a person is told.
- **A repeated notice, click or confirmation is not a second payment.** A conditional update, a unique reference or an idempotency key stands behind each.
- **Switches.** `payments` gates only `/payments/*` and `/me/payments/*`; `wallet` gates `/me/wallets`, `/admin/wallets`, `/admin/wallet/*` and `/wallet/*`. Both are off by default. Notices, the review queue, payment methods and everything about memberships have no switch. A switched-off address answers as the switch does in [04-instance](../README.md). The jobs run regardless.

## Neighbours

`12-buying` (cart, checkout, the order the money is for), `11-order-desk` (refunds, the order's own payment buttons), `09-catalogue` (customer groups, granted memberships, currencies and rates), `14-messaging` (templates, channels, the messages named here), `04-instance` (settings and switches), `02-people` (customer pages, merging accounts), `15-data-support` (export and erasure). See [the folder list](../README.md).

Reference: [payments](../../payments.md) · [wallet](../../wallet.md) · [webhooks](../../webhooks.md) · [chat bots](../../chat-bots.md) · [authorization](../../authorization.md) · [screens](../../admin-panel/screens.md).

## Files

| File                                                     | What it tells                                                                    | Operations |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------- |
| [payment-methods.md](payment-methods.md)                 | The ways to pay: set up, switch off, trash, and what a payer is offered          | 7          |
| [paying-for-a-record.md](paying-for-a-record.md)         | A person pays: start, go away, come back, hand in a receipt, withdraw            | 7          |
| [bank-gateways.md](bank-gateways.md)                     | Sent to a bank by a posted form, and posted back; a return that never came       | 2          |
| [payment-review.md](payment-review.md)                   | An operator looks at a receipt and decides                                       | 4          |
| [notices-from-outside.md](notices-from-outside.md)       | What machines tell the instance, and what it believes                            | 6          |
| [own-wallets.md](own-wallets.md)                         | A person reads and moves their own credit                                        | 6          |
| [topping-up.md](topping-up.md)                           | Credit bought at a gateway, offline or in an app store; the desk that watches it | 7          |
| [top-up-products.md](top-up-products.md)                 | What amounts are sold, for how much and where                                    | 4          |
| [wallet-desk.md](wallet-desk.md)                         | An operator reads, opens, freezes and adjusts a wallet                           | 9          |
| [membership-plans.md](membership-plans.md)               | What a membership is and what it unlocks; the public shelf                       | 10         |
| [memberships-and-renewal.md](memberships-and-renewal.md) | Holding one: grace, cards, automatic renewal, failed charges                     | 11         |
