# Wallet desk

Where staff look at one customer's credit, open a wallet, freeze it, and give or take credit by hand. It is the support desk's answer to "where is my refund" and the control room when something is wrong.

## Who, and what must be true first

- **Reading**: `users.list` (wallets of a person), `users.view` (one wallet, its entries). **Opening, freezing, backfill**: `users.create`. **Adjusting**: `users.wallet_adjust.create`, capability `wallet_adjust:manage`, given to no ordinary role.
- The `wallet` switch is on. Screen "Wallets", `/commerce/wallets`; also the wallet tab of a customer (02-people).
- One wallet at a time, on purpose: there is no list of all wallets.
- **Only for an operator who speaks for the instance**: a wallet holds money that is spent in every organisation. Anyone
  else is 403 `wallet.instance_only`, the deposits and every write included ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  U["Pick a customer"] --> L["GET /admin/wallets/?userId="]
  L -->|"none"| P["An empty list: a staff read makes nothing"]
  L --> W["One wallet"]
  P --> N
  W --> S["Summary and entries"]
  W --> F{"Freeze or unfreeze"}
  W --> A{"Adjust"}
  A -->|"own wallet"| X["403 wallet.cannot_adjust_own, audited"]
  A -->|"debit over what is free"| Y["409 wallet.insufficient_funds"]
  A -->|"reason given"| E["Ledger entry, email with the reason"]
  N["Open another wallet"] --> W
```

## Journeys

### J1. Support answers "my refund is missing"

**Where they are.** The customer's page or "Wallets" with the customer picked.

1. `GET /admin/wallets/?userId=…` → their wallets with balance, held, available, drift. Without `userId`: every wallet of the instance, each with whose it is (`user`), for a desk that browses; only an operator who speaks for the instance, others are refused 403 `wallet.instance_only`. If they had none the list is empty: a staff read makes no wallet (F-536); the customer's own `GET /me/wallets` still makes the default one.
2. `GET /admin/wallets/{id}` → numbers and the latest entries.
3. `GET /admin/wallets/{id}/summary?from&to` for the month, `GET /admin/wallets/{id}/entries?kind=…`, and `GET /admin/wallets/{id}/entries/{entryId}` for the line: which order, which operator.
   Its `reason` is in the operator's language where the system wrote it, and as typed where a colleague did.
4. They read the entry's code to the customer, who sees the same code in [their own history](own-wallets.md).

**Result.** Found, or shown to be absent.

**If, and else.**

| What is different            | Answer                                            | What the person sees                     | What next                                                        |
| ---------------------------- | ------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------- |
| Unknown wallet               | 404 `wallet.not_found`                            | —                                        | —                                                                |
| Unknown entry                | 404 `wallet.entry_not_found`                      | —                                        | —                                                                |
| Unknown kind, or a bad range | 400 `wallet.unknown_kind`, `wallet.invalid_range` | —                                        | —                                                                |
| Drift shown                  | 200 with `drifted`                                | Balance and ledger differ; writes refuse | No repair button; on the server, `npm run wallet:reconcile` (J5) |
| Available under balance      | 200: a hold                                       | No list of holds here                    | Wait; the sweep frees expired holds every 5 minutes              |
| Without `users.view`         | 403                                               | —                                        | —                                                                |

**What else changes.** Nothing: reading writes nothing. **Order and time.** — **Can it be taken back.** —

### J2. An operator gives 10 as an apology

**Where they are.** The wallet's page, "Adjust".

1. Direction credit, amount, and a reason the **customer will read**. The form makes one `idempotencyKey` when it opens (in the body, or as the `Idempotency-Key` header; either alone is the key).
2. `POST /admin/wallets/{id}/adjust` → 200 with the new numbers.
3. The customer gets `wallet.credited` with the reason in it, by email.

**Result.** One entry of kind admin adjustment, with the operator's id.

**If, and else.**

| What is different               | Answer                                                          | What the person sees           | What next                         |
| ------------------------------- | --------------------------------------------------------------- | ------------------------------ | --------------------------------- |
| No reason or only spaces        | 400, `wallet.reason_required` for spaces                        | —                              | —                                 |
| Own wallet, in either direction | 403 `wallet.cannot_adjust_own`, and an audit row of the attempt | —                              | A colleague                       |
| Debit of more than is available | 409 `wallet.insufficient_funds`                                 | —                              | Less; held credit cannot be taken |
| Over the ceiling                | 422 `wallet.amount_too_large`                                   | —                              | —                                 |
| Drift                           | 409 `wallet.balance_drift`                                      | —                              | A developer                       |
| Second click, same key          | 200, no second entry, no second email; no second audit row      | Same numbers                   | —                                 |
| Same key, other amount          | 409 `wallet.idempotency_mismatch`                               | —                              | A new key                         |
| Header and body keys differ     | 422 `wallet.idempotency_key_mismatch`                           | —                              | Send one key                      |
| No key, two clicks              | Two entries                                                     | 20 given                       | Debit 10                          |
| Frozen wallet                   | 200, also for a debit                                           | —                              | —                                 |
| Without the capability          | 403                                                             | The button should not be drawn | —                                 |

**What else changes.** Audit (direction, amount, owner, reason, entry), event `wallet.entry.appended`, email.

**Order and time.** Under the wallet's lock. **Can it be taken back.** By the opposite adjustment, if it was not spent.

### J3. An operator freezes a suspicious wallet

**Where they are.** The wallet's page.

1. "Freeze" → `POST /admin/wallets/{id}/status` `FROZEN`, with an optional `reason` → 200. The wallet's `freeze` then says since when, why and by whom, to staff only (#348).
2. The customer, the next time: 422 `wallet.frozen` on a transfer or a top-up; at the checkout an explicitly chosen wallet is refused and an automatic one is skipped. Merging accounts is blocked. Credit still lands.
3. "Unfreeze" → the same with `ACTIVE`.

**Result.** Spending stops; holds already made are captured as before.

**If, and else.** Unknown: 404 `wallet.not_found`. Already so: 200, audited again. Without `users.create`: 403, although the person may well edit users. Frozen again without a reason: what was known stays. No message to the customer: they meet a refusal that does not say why (**dead end** but support). One the system froze after a refund has `freeze.by: null` and `freeze.depositId`: that deposit says what is owed (`refundReportedAt`, `amountMinor` less `reversedMinor`), so read it before unfreezing.

**What else changes.** Audit `WalletStatusChange`. **Order and time.** A transfer that passed its check a moment before goes through. **Can it be taken back.** Yes.

### J4. An operator opens a wallet, or one for everybody

**Where they are.** A customer who needs a second wallet; or an instance that has just switched wallets on.

1. One: `POST /admin/wallets/` with owner, currency, perhaps code, title, purpose, default → 201 for a wallet this call made.
2. Everybody: `POST /admin/wallets/backfill` → runs while the browser waits, over every user, and answers how many it passed.

**Result.** Wallets exist.

**If, and else.**

| What is different                                 | Answer                                                                                | What the person sees                        | What next                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------ |
| Unknown currency                                  | 422 `currency.not_found` (field `currencyCode`)                                       | —                                           | —                                                                              |
| The owner already has that code, same currency    | 200 with the existing wallet, no creation audited; title and the rest ignored (F-534) | "Already there"                             | —                                                                              |
| The owner already has that code, another currency | 409 `wallet.code_taken_other_currency` (F-534)                                        | Refused                                     | Another code                                                                   |
| Unknown owner                                     | 404 `user.not_found` (F-535)                                                          | —                                           | —                                                                              |
| A second "default" in one currency                | 201; the old default is no longer (#348)                                              | One default                                 | Checkout, refunds and cashback use the new one. A backfill never takes it away |
| Backfill on many users                            | One long request; a proxy may cut it                                                  | An error while it goes on or stops half way | Press again: it is repeatable                                                  |
| Some users fail in a backfill                     | Counted as processed                                                                  | A number that looks complete                | The log                                                                        |
| Second click on backfill                          | Both run; unique codes prevent doubles                                                | —                                           | —                                                                              |

**What else changes.** Audit `WalletCreate`, only for a wallet the call made (F-534). No message to customers. **Order and time.** — **Can it be taken back.** No: wallets are not closed.

### J5. The nightly check finds a wallet that does not add up

**Where they are.** An operations message `wallet.reconciliation_mismatch` naming up to 50 wallets.

1. They open each: J1. The check changes nothing.
2. Writes to such a wallet answer 409 `wallet.balance_drift`, for the customer too.

**Result.** Known, and stopped. **If, and else.** Over 50: the rest are only in the log (_unverified_ how many lines). **What else changes.** — **Order and time.** Daily. **Can it be taken back.** Whoever runs the server, once the cause is known: `npm run wallet:reconcile` lists every such wallet, and with `-- --correct` sets each balance to its ledger's sum, audited as `wallet.balance_corrected` (#348). Nothing in the panel.

## Seen as a product

1. **Fixed (F-534):** an existing owner and code answers 200 with that wallet and no creation audit when the currency matches, and 409 `wallet.code_taken_other_currency` when it does not; 201 is for a wallet the call made (`src/services/wallet/wallet.service.ts`, `adminCreateWallet`).
2. **Fixed (F-535):** the same function checks the owner first: an owner that is nobody is 404 `user.not_found`.
3. **Fixed (F-040):** the audit of an adjustment carries its reason and the entry it wrote, and a repeat of the same key, which moves
   nothing, is not audited again.
4. **Fixed (F-171):** src/services/wallet/wallet.service.ts — the operator's `idempotencyKey` is written to the ledger as `admin:<key>`, so no key an operator can type is one the system writes. A key an operator used before, stored as typed, is still recognised as a retry (an adjustment entry already under that key is used as stored; nothing was rewritten).
5. **Fixed (F-536):** `GET /admin/wallets?userId=` reads with provisioning off: a customer with no wallet has an empty list (`src/controllers/wallet/wallet.controller.ts`).
6. **Fixed (#348):** a freeze has a reason, a date and an author, or the refunded top-up behind it, and the system's freeze is in the audit log too.
7. Opening, freezing and backfilling are `users.create`: a person who may register customers may stop their money.
8. **Partly fixed (#348):** `npm run wallet:reconcile` lists and repairs drifted wallets; the panel does neither.
9. Backfill belongs in a job with progress and a list of failures.
10. **Partly fixed (#222):** `GET /admin/wallets/` without `userId` lists every wallet with its owner, for an operator who speaks for the instance. "All frozen wallets", "all balances over X", "total we owe" still cannot be asked here (a report exists, _not checked_ what it totals).
11. Credit by hand has no limit and no second person above an amount.

## Operations told here

| Operation                                   | Journey | Scenario document                                                                           |
| ------------------------------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `GET /admin/wallets/`                       | J1      | [scenario](../../endpoints/scenarios/admin-wallets/GET_admin_wallets.md)                    |
| `POST /admin/wallets/`                      | J4      | [scenario](../../endpoints/scenarios/admin-wallets/POST_admin_wallets.md)                   |
| `POST /admin/wallets/backfill`              | J4      | [scenario](../../endpoints/scenarios/admin-wallets/POST_admin_wallets_backfill.md)          |
| `GET /admin/wallets/{id}`                   | J1      | [scenario](../../endpoints/scenarios/admin-wallets/GET_admin_wallets_id.md)                 |
| `POST /admin/wallets/{id}/adjust`           | J2      | [scenario](../../endpoints/scenarios/admin-wallets/POST_admin_wallets_id_adjust.md)         |
| `GET /admin/wallets/{id}/entries`           | J1      | [scenario](../../endpoints/scenarios/admin-wallets/GET_admin_wallets_id_entries.md)         |
| `GET /admin/wallets/{id}/entries/{entryId}` | J1      | [scenario](../../endpoints/scenarios/admin-wallets/GET_admin_wallets_id_entries_entryId.md) |
| `POST /admin/wallets/{id}/status`           | J3      | [scenario](../../endpoints/scenarios/admin-wallets/POST_admin_wallets_id_status.md)         |
| `GET /admin/wallets/{id}/summary`           | J1      | [scenario](../../endpoints/scenarios/admin-wallets/GET_admin_wallets_id_summary.md)         |
