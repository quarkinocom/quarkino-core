---
id: GET /me/wallets/{id}/deposits/{depositId}
auth: user
feature: wallet
test: test/endpoint/wallet/deposit-history.test.ts
dependsOn:
  - GET /me/wallets/{id}/deposits
settings: []
i18n: error messages only
notes: "M81 T81.10. One deposit, as the list answers it. 🔴 `rejectReason` is an operator's word and nothing else: a payment that failed at the gateway carries none (S3). The deposit is looked for INSIDE the wallet the path names (S4)."
---

# GET /me/wallets/{id}/deposits/{depositId} — one top-up, in full

- **Auth:** user · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/deposit-history.test.ts`

What `GET /me/wallets/{id}/deposits` answers for one deposit, for a client that was handed an id by
the start (`POST /me/wallets/{id}/deposits`) and wants to know what became of it: paid, still
waiting, refused and why.

## The reason a person gave, and only that

A top-up paid by a bank transfer is decided by an operator, who may refuse the receipt and must say
why (`POST /admin/payments/transactions/{id}/reject`). The payer is told once, by a notification,
and until 2.0.0 that was the only place the reason was: a client opening the purchase later had
nothing to show. S1 reads it here, and reads the payment's row to prove it is the same text.

`rejectReason` is filled only where the latest payment FAILED and its row holds a reason, which
only an operator's refusal writes. S3 fails a payment with none.

## 🔴 Two ids, and the second is read inside the first

The path names a wallet and a deposit. The wallet must be the caller's, and the deposit is then
looked for in that wallet, by both ids in one `where`. S4 crosses them every way: their wallet with
their deposit, my wallet with their deposit, their wallet with MY deposit. The third is the one a
handler that loaded the deposit first and checked its owner would answer with a 200.

| #   | Given / When                                                                | Then                                                                                        | Class     |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------- |
| S1  | 🔴 a deposit an operator refused with a reason (AC3)                        | 200; `status: FAILED`, `payment.status: FAILED`, `rejectReason` the operator's text         | happy     |
| S2  | a second input: each of the four deposits of the list                       | 200; the object the list answered for it, field for field                                   | happy     |
| S3  | 🔴 a payment that failed with no person's word behind it                    | `payment.status: FAILED`, `rejectReason: null`                                              | happy     |
| S4  | 🔴 their wallet + their deposit; mine + theirs; theirs + mine; a missing id | 404 each: `wallet.not_found` for a foreign wallet, `wallet.deposit_not_found` inside my own | ownership |
| S5  | no cookie                                                                   | 401                                                                                         | unauth    |

**Not applicable:** `validation` (no body and no query; the ids are opaque strings), `forbidden` (S4
is the refusal), `conflict` and `round-trip` (a read), `list`, `locale`, `pii` (the list's S12 walks
the same object), `feature-gate` (the list's S9: one plugin, one gate), `ratelimit`.
