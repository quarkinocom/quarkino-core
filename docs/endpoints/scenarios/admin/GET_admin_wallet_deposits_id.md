---
id: GET /admin/wallet/deposits/{id}
auth: admin
feature: wallet
test: test/endpoint/admin/wallet-deposits.test.ts
dependsOn:
  - GET /admin/wallet/deposits/
settings: []
i18n: n/a
notes: "M81 T81.10. One deposit of any wallet, as the list answers it, behind `wallet_deposits.view`. The guard answers before the id is read: 403 says nothing of whether the deposit exists (S3)."
---

# GET /admin/wallet/deposits/{id} — one top-up of any wallet

- **Auth:** admin (`wallet_deposits.view`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-deposits.test.ts`

The row `GET /admin/wallet/deposits` answers, for an operator who was given a deposit's id (by a
customer, by a payment in the queue whose `relatedId` it is) and opens it directly: whose wallet,
the state, both amounts, the product as it was, how it was paid, the payment's tracking code and
status, and the reason where an operator refused it.

It is read by its own id, with no wallet in the path: staff do not need to know whose it is, which
is what the list is for. Like the list it is instance-wide (see `GET_admin_wallet_deposits.md`).

| #   | Given / When                                                       | Then                                                   | Class     |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------ | --------- |
| S1  | each of one person's four deposits                                 | 200; the object the list answered, field for field     | happy     |
| S2  | a second input: the refused one                                    | `userId`, `walletId`, `status: FAILED`, `rejectReason` | happy     |
| S3  | an id that never existed                                           | 404 `wallet.deposit_not_found`                         | notfound  |
| S4  | 🔴 `payments:review` alone, on a real id and on one that never was | 403 both, and the two bodies are **identical**         | forbidden |
| S5  | nobody signed in                                                   | 401                                                    | unauth    |

**Not applicable:** `validation` (no body, no query), `conflict` and `round-trip` (a read),
`ownership` (staff), `list`, `locale`, `pii`, `ratelimit`, `feature-gate` (the customer list's S9
holds the gate for the module's routes).
