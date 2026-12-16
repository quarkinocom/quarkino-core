---
id: POST /me/wallets/{id}/deposits/{depositId}/confirm
auth: user
feature: wallet
test: test/endpoint/wallet/top-up-products.test.ts
dependsOn:
  - POST /me/wallets/{id}/deposits
settings:
  - wallet_deposit_mode
i18n: n/a
notes: "🔴 A client's word is not a payment. The receipt goes to the product's receipt provider and the STORE's answer decides; one purchase credits one deposit."
---

# POST /me/wallets/{id}/deposits/{depositId}/confirm — scenarios

- **Auth:** user · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/top-up-products.test.ts`

## 🔴 A client's word is not a payment

The client says "I bought it" and sends a receipt. Nothing here believes that. The receipt is taken
to the receipt provider the product named when the deposit was opened
(`wallet.topUp.receiptProvider`), and what the store says decides:

| The store says | What happens                                                             |
| -------------- | ------------------------------------------------------------------------ |
| `purchased`    | the wallet is credited once, the deposit is `PAID`, the store is told    |
| `consumed`     | the same: paid for and already marked used (a repeat of a confirm)       |
| `refunded`     | 422 `wallet.receipt_refunded`; the deposit is closed `FAILED`            |
| `unknown`      | 200 with `PENDING`: nothing is credited and the client may send it again |

A provider that throws is `unknown`: a store that could not be asked has not said no.

So the scenarios that carry the weight are the ones where the client is wrong or lying, and each
asserts the **balance**, because a refusal that still credited would be found only by an accountant.

## What makes one purchase one credit

A SHA-256 of the provider and the store's purchase id is written to the deposit, under a unique
index, **before** anything is credited. Two confirms of one receipt on two deposits cannot both
write it (S7). The receipt itself is never stored and never logged (S1 looks for it in the row).

The `payload` is the other half. It is opened with the deposit, handed to the store with the
purchase and handed back inside the receipt, so a receipt bought for one deposit cannot be passed
off as another person's (S6). The one case honoured is the same person, the same product, started
twice and paid once (S8): the deposit confirmed is credited and the other is closed `SUPERSEDED`.

The store in the test is a probe module declaring a receipt provider, which is how a project
connects one. The one store the wallet ships is held, over the store's documented answers, in
`test/integration/wallet-cafebazaar-store.test.ts`.

| #   | Given / When                                                        | Then                                                                                      | Class                |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------- |
| S1  | 🔴 a receipt the store confirms                                     | 200 `PAID`; balance +credit; one `DEPOSIT` entry; acknowledged; **no receipt in the row** | happy + round-trip   |
| S2  | 🔴 the same receipt again, and again once the store says `consumed` | 200 `PAID` each time; **one** ledger entry                                                | idempotency          |
| S3  | 🔴 a receipt the store does not know; a store that throws           | 200 `PENDING`, balance 0; the real receipt later is honoured                              | happy                |
| S4  | a purchase the store refunded                                       | 422; deposit `FAILED`; a later receipt on it is 409                                       | conflict             |
| S5  | 🔴 a real receipt for a cheaper product                             | 422 `wallet.receipt_mismatch`; balance 0; not acknowledged                                | validation           |
| S6  | 🔴 a receipt carrying somebody else's payload                       | 422; the thief's balance 0; the owner still confirms theirs                               | ownership            |
| S7  | 🔴 a receipt already credited, sent on a second deposit             | 409 `wallet.receipt_already_used`; balance unchanged; the second stays `PENDING`          | conflict             |
| S8  | started twice, paid once, confirmed on the other deposit            | 200 `PAID`; the first is `SUPERSEDED`; confirming it too is 409                           | happy                |
| S9  | the store cannot be told the purchase was used                      | 200 `PAID`: the credit stands                                                             | happy                |
| S10 | 🔴 somebody else's deposit; a deposit under another wallet; unknown | 404 each, **and the store is not asked**                                                  | ownership + notfound |
| S11 | a deposit of a free amount                                          | 422 `wallet.deposit_not_by_receipt`                                                       | validation           |
| S12 | no receipt; an empty one; a stray property; no session              | 400, 400, 400, 401; the store is not asked                                                | validation + unauth  |
| S13 | 🔴 the store's module is not composed any more                      | 422 `wallet.receipt_provider_unavailable`; the deposit stays `PENDING`                    | conflict             |
| S14 | the `wallet` feature off                                            | 404; nothing credited                                                                     | feature-gate         |

**Not applicable:** `forbidden` (S10 is the refusal: an opaque id is 404, never 403), `list`,
`locale`, `ratelimit` (the `authenticated-write` tier).

**Beside the endpoint:** a refund the store reports after the credit is not a request of the
client's. `reportTopUpRefund` is called by the provider's module, and is held in the same test file:
the credit is debited again (`DEPOSIT_REVERSAL`), or, where it was already spent, the wallet is
frozen and nothing is taken below zero; an operator is told once in both cases.
