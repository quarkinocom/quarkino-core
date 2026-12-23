# Wallet: topping up and spending

Store credit is money with three doors in and two out. The walk follows one customer's 20 from their bank to
a lamp, and the operator who explains where 12 of it went.

## Who, and what must be true first

- **Customer** with an account; the switches `wallet` and, for a gateway, `payments`.
- **Owner**: a wallet mode (free amounts or products), currencies, ceilings, whether refunds may go there.
- **Support** with `wallets` permissions; the adjust power is separate.

## The walk in one picture

```mermaid
sequenceDiagram
  participant C as Customer
  participant A as API
  participant G as Gateway or app store
  participant W as Worker
  participant S as Support
  participant I as Inbox
  C->>A: "GET /me/wallets/ (makes it)"
  C->>A: "POST /me/wallets/{id}/deposits"
  C->>G: pays
  G->>A: notice
  A->>A: "credit, in the payment's own transaction"
  A->>I: wallet.credited
  C->>A: "POST /checkout/ {useWallet: true}"
  A->>A: hold
  alt credit covers all
    A-->>C: "order paid at once"
  else a part
    C->>G: pays the rest
    A->>A: "hold captured in the paid move"
  end
  W->>A: "every 5 minutes: free lapsed holds"
  S->>A: "GET /admin/wallets/?userId="
  S->>A: "POST /admin/wallets/{id}/adjust"
  A->>I: wallet.credited
  W->>A: "daily: does every wallet add up"
```

## The walk

1. **First look.** `GET /me/wallets/` makes one wallet per configured currency ([own wallets](../13-money/own-wallets.md) J1).
   The page shows **available**, not balance: balance less what is held.
2. **Top up**, one of three ways ([topping up](../13-money/topping-up.md)):
   - J1, a gateway: `POST /me/wallets/{id}/deposits` with an `Idempotency-Key`, then pay;
   - J2, an app store: buy there, then `POST /me/wallets/{id}/deposits/{depositId}/confirm` with the proof;
   - J3, a transfer, with [a receipt and a reviewer](paid-by-transfer.md), and no 48-hour clock.
3. **Credit lands** in the same transaction as the payment's confirmation; `wallet.entry.appended` goes to
   [webhooks](../14-messaging/webhooks.md), `wallet.credited` to the mailbox.
4. **Spend.** `useWallet: true` at [checkout](../12-buying/checkout.md) J3. Covers all: the order is paid in the
   same request. A part: held, the [gateway](paid-online.md) gets the rest. Not a wallet of the order's
   currency: when none was named, **the wish is ignored** and the whole price is due.
5. **Move** between one's own wallets: `POST /me/wallets/{id}/transfers`; the fee and the rate are told after.
6. **Earn.** Cash-back with [delivered](paid-to-delivered.md); credit from [support](../13-money/wallet-desk.md) J2;
   refunds ([four doors](return-and-refund.md)).
7. **Ask.** `GET /me/wallets/{id}/summary` and `/entries`; each entry has a code that support reads too
   ([wallet desk](../13-money/wallet-desk.md) J1).
8. **The nightly check** compares every ledger with its balance. A wallet that does not add up refuses writes
   (409 `wallet.balance_drift`), and `wallet.reconciliation_mismatch` goes to operations (J5).
9. **The store changes its mind.** For 30 days a daily re-check asks the stores; a reversed purchase takes the
   credit back, and what was already spent freezes the wallet (`wallet.top_up_refund_uncovered` to staff). A refund at
   the card gateway does the same through its `charge.refunded` notice, a part by the same share (F-163).

## Decision points

- **Refund to the wallet or to the card?** The card's part goes to the card, the wallet's part to the wallet
  unless `wallet_refundable` is off. There is no choice per order.
- **Freeze** ([wallet desk](../13-money/wallet-desk.md) J3): stops spending and moving; **credit still lands**.
- **Apologise** with credit: the reason is read by the customer, in the operator's language.

## Where it breaks off, and how it is picked up

| Where                                  | What is left                                                                                         | How to go on                                                                              |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Deposit started, not paid              | An open deposit                                                                                      | `GET /me/wallets/{id}/deposits`, pay it or leave it                                       |
| Paid, amount differs                   | Card or generic gateway: `payments.amount_mismatch`, open; a redirecting bank: `FAILED`, no flag     | [Review](../13-money/payment-review.md) J3; [bank gateways](../13-money/bank-gateways.md) |
| Over the ceiling at confirmation       | Money taken, `payments.apply_refused`                                                                | Raise the ceiling, confirm again; or refund outside                                       |
| Order abandoned with a hold            | Less available than they think                                                                       | The hold lapses (`wallet.hold_expired`), swept every five minutes                         |
| Store product id changed after buying  | Credited: the store is asked about the id the deposit was opened with (F-170)                        | —                                                                                         |
| Refund at the card gateway of a top-up | The credit is taken back, whole or the same share; spent: the wallet frozen, staff told once (F-163) | Settle the frozen wallet by hand                                                          |
| Drift                                  | A wallet that refuses everything                                                                     | A developer: dead end in the panel                                                        |
| Account erased                         | Wallet, deposits, holds and ledger stay                                                              | [Data and erasure](data-copy-and-erasure.md): whoever erases pays it out first            |

## What others see at the same moment

- **The desk**: `walletApplied` on the order. **The gateway**: only its part. **Another session of the same
  customer**: available drops with the hold, at once.
- **Auditor**: `WalletAdjust`, `WalletStatusChange`, `WalletCreate`, `WalletBackfill`, and a refused attempt of
  an operator on their own wallet (`WalletAdjustSelfRefused`). Not the customer's own movements: those are
  the ledger.

## Hand-overs

Customer → gateway → API; customer → support by an entry's code; job → operations (mismatch) → developer.

## Seen as a product

1. The customer's own read makes the default wallet, so wallets exist for people who never asked; support's read no longer does (F-536).
2. A wallet cannot be closed and cannot be paid out; the only way is an adjustment whose reason is a sentence.
3. **Fixed (F-163):** a card gateway's refund of a top-up takes the credit back as a store's does, a part by the same share.
4. **Fixed (F-646):** the documents now say what the ledger does: a frozen wallet still receives credit
   ([topping up](../13-money/topping-up.md), item 10).
