---
id: POST /admin/wallets/{id}/adjust
auth: admin
feature: wallet
test: test/endpoint/admin/wallets.test.ts
dependsOn: [POST /admin/wallets/]
settings: []
i18n: error messages only
notes: "#942 — both halves fixed in wave 2. The self-credit refusal exists (W2.3, audited in either direction), and minting store credit is its own grant: `users.wallet_adjust.create` ← `wallet_adjust:manage`, carved out of `users.*` because a tender at checkout is not user administration."
---

# POST /admin/wallets/{id}/adjust — the endpoint that creates money

- **Tier:** 3 · **Auth:** admin (`users.wallet_adjust.create` ← `wallet_adjust:manage`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallets.test.ts`

## 🔴 A self-credit is not refused (#942)

Acceptance criterion 1 reads, in full: _"An adjustment requires a reason and writes an audit entry
naming the admin, the wallet and the amount; **a self-credit is refused**."_ The first two clauses
hold. The third describes a check that does not exist.

Measured, one admin acting through the admin API:

```
open a wallet for the acting admin        → 201
the admin credits THEIR OWN wallet 100000 → 200 PERFORMED, balance 100000
```

What makes this a missing check rather than missing information is that the audit row already
carries both operands and compares neither:

```json
{
  "action": "wallet.adjust",
  "actorId": "cmtw221d…",
  "meta": { "amountMinor": 100000, "ownerUserId": "cmtw221d…" }
}
```

Same id, twice, on one row. So the fix has nothing to look up — and, less comfortably, a review of the
audit log will not show this either, because spotting it means noticing that two id fields match and
nothing draws attention to that. S6 is written the way the criterion asks and skipped against #942.

## The capability was the `users` resource, not a finance one (#942 — fixed)

`wallet.routes.ts` guarded all six endpoints with `users.list` / `users.create` / `users.view`. Store
credit is a tender at checkout, so anyone trusted to administer user accounts could create money —
a wider group than anyone would choose deliberately for a finance power, and the reason the
`forbidden` scenarios below proved the guard worked rather than that the guard was the right one.

This endpoint alone now declares `users.wallet_adjust.create`. **Three segments**, so a two-segment
`users.*` can never cover it: `grantCovers` matches segment-wise, which makes the carve-out
structural rather than a convention somebody has to remember. The other five endpoints keep their
`users.*` guards, because listing a customer's wallets, opening one, reading its history and freezing
one are customer administration and none of them brings a cent into being.

S10 is the proof, and its actor matters: it holds `users:manage` — a real grant that reaches every
other route on this surface — so the 403 can only be the carve-out. An actor holding nothing would
collect the same 403 from the ordinary gate and prove nothing, which is #1069's complaint about the
orders suites.

## Two validation layers, and neither lets a reasonless adjustment through

The schema requires `reason` (1–500 characters) and a `direction` from a closed set, refusing 400
before the handler runs. S2 asserts the balance is still zero afterwards, because a validation
scenario that only checks the status would not notice a write that happened first.

## A credit past what a wallet holds is a 422, not a 500 (M81 T81.10)

Every amount is a signed 32-bit integer of minor units, so a balance ends at 2,147,483,647. T81.1
ran what happened past it: the database refused the write and this route answered **500
`error.internal`**, for the amount that fits and overflows the balance and for the amount that is
itself too large. Both are now **422 `wallet.amount_too_large`**, naming `amountMinor`, asked at the
ledger before anything is written (S11, S12). A debit is never stopped by the ceiling (S13).

The request schema gives `amountMinor` no maximum, deliberately: 1.0 published it without one, and
adding one would refuse, with a different status, a request that release accepted. The refusal is
the service's, so it is the same answer through every door an amount comes in by; those other doors
(a top-up, a transfer, a hold) are held in the same test file,
`test/endpoint/wallet/amount-ceiling.test.ts`.

| #   | Given / When                                             | Then                                                                          | Class              |
| --- | -------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------ |
| S1  | `{ direction: "CREDIT", amountMinor: 5000, reason }`     | 200; the counter reads 5000 and one ledger entry exists                       | happy + round-trip |
| S2  | no `reason`; an empty one; an unknown `direction`        | 400 each, naming the field; the balance is still 0                            | validation         |
| S3  | 🔴 any successful adjustment (**AC1**)                   | one audit row: the admin, the wallet, the amount, the direction and the owner | round-trip         |
| S4  | an unknown wallet id                                     | 404 `NOT_FOUND`                                                               | notfound           |
| S5  | no cookie; an admin without `users:manage`; a customer   | 401, 403, 403 — and the balance unchanged                                     | unauth + forbidden |
| S6  | an admin credits their OWN wallet (**AC1**)              | 403, audited as a refused attempt; the balance unchanged (W2.3)               | forbidden          |
| S10 | 🔴 an admin holding `users:manage` and nothing else      | 403 on adjust, 0 ledger rows — and 200 on list, read and freeze (#942)        | forbidden          |
| S11 | 🔴 a wallet at 2,147,483,647; a credit of 1 (T81.10 AC5) | 422 `wallet.amount_too_large`; one entry, the balance unchanged               | validation         |
| S12 | 🔴 an empty wallet; a credit of 2,147,483,648            | 422 `wallet.amount_too_large`; no entry                                       | validation         |
| S13 | a wallet at the ceiling; a debit of 1                    | 200; the balance is one less                                                  | happy              |

**Not applicable:** `conflict` (a debit beyond the balance is covered by `wallet-surface.test.ts`),
`list`, `ownership`, `locale`, `pii`, `ratelimit`. `feature-gate` is asserted for all six together.
