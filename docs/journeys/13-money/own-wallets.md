# Own wallets

Store credit seen by the person who owns it: how much there is, how much of it can be spent now, where each amount came from, and moving it between their own wallets. A shop has wallets for refunds kept in the house, cashback, gifts and prepaid use.

## Who, and what must be true first

- **Signed-in customer**; everything here is their own. The `wallet` switch is on (off by default).
- Settings: `wallet_auto_provision` (default true) makes a wallet on the first look; `wallet_auto_currencies` says in which currencies (default the instance's); `wallet_conversion_fee_percent` (with the shop) is the fee of moving between currencies.
- For moving between currencies: an exchange rate in force (10-promotions-tax-shipping).
- Spending at the checkout, and holds, are told in 12-buying.

## The map

```mermaid
flowchart TD
  V["Open My wallet"] --> P{"Any wallet?"}
  P -->|"no, and provisioning is on"| M["One is made per currency"]
  P -->|"no, and it is off"| E["Empty list: nothing to do"]
  P -->|"yes"| B["Balance, held, available"]
  M --> B
  B --> H["Entries, one entry, summary of a period"]
  B --> T{"Move to another own wallet"}
  T -->|"same currency"| S["Moved at once"]
  T -->|"other currency"| R{"Rate in force?"}
  R -->|"no"| X["422 wallet.no_exchange_rate"]
  R -->|"yes"| C["Amount plus fee leaves, converted amount lands"]
  B --> TU["Topping up"]
```

## Journeys

### J1. A customer looks at their credit for the first time

**Where they are.** The account page; "My wallet" is new to them.

1. `GET /me/wallets/` → the wallets, paged. If they had none, one was just made per configured currency, titled "Store credit" in the reader's language, with balance 0.
2. The page shows **available** as the big number and, if anything is held, "held" beside it. `balance` is what the ledger says; `available` is that less open holds (a checkout in progress).
3. They open one: `GET /me/wallets/{id}` → the same numbers and a page of the latest entries.

**Result.** A wallet exists. It stays even if never used.

**If, and else.**

| What is different                                   | Answer                                                                    | What the person sees                                                                   | What next                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Provisioning switched off and none opened for them  | 200, empty                                                                | "No wallet"; the page has no call to make one                                          | Ask support ([wallet desk](wallet-desk.md)); **dead end** by itself |
| Opens `GET /me/wallets/{id}` directly before a list | 404 if it does not exist: detail makes nothing                            | Not found                                                                              | Open the list                                                       |
| Another person's id                                 | 404 `wallet.not_found`                                                    | Not found                                                                              | —                                                                   |
| The counter and the ledger disagree                 | 200 with `drifted: true` and `driftMinor`                                 | If the page shows it, an internal fault; money moves answer 409 `wallet.balance_drift` | **Dead end** for them; operators get the nightly mismatch           |
| Frozen                                              | 200 with its status                                                       | Balance, but moves and top-ups are refused                                             | Support; no reason is given                                         |
| Several currencies                                  | One wallet each, never added together                                     | Two numbers                                                                            | —                                                                   |
| Another language                                    | The title of a wallet the system opened is read in the request's language | "اعتبار فروشگاهی" in Persian; a wallet an operator named keeps its name                | —                                                                   |
| `wallet` switched off later                         | The switch's refusal                                                      | The page is gone; the credit remains                                                   | —                                                                   |
| Session ended                                       | 401                                                                       | Sign in                                                                                | —                                                                   |

**What else changes.** New wallet rows on a read. **Order and time.** Two first looks at once make one wallet: a unique owner and code. **Can it be taken back.** There is no closing of a wallet.

### J2. A customer asks "why is it 12 less than yesterday?"

**Where they are.** The wallet's page.

1. `GET /me/wallets/{id}/summary?from=…&to=…` → opening, closing, and the total of each kind of movement. The page shows "you had, you have".
2. `GET /me/wallets/{id}/entries?kind=…&from=…&to=…`, by cursor → each with a code, kind, direction, amount, balance after, reason.
3. One line: `GET /me/wallets/{id}/entries/{entryId}` → what it was for (order, transfer, adjustment). An entry about an order carries `reference.label`, the order's number, in the list and in the line, so the page can say which order without asking for it.

**Result.** They can name the entry's code to support.

**If, and else.**

| What is different           | Answer                                                                                                           | What the person sees                        | What next                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| Unknown kind                | 400 `wallet.unknown_kind`                                                                                        | —                                           | —                                                             |
| End before start            | 400 `wallet.invalid_range`                                                                                       | —                                           | —                                                             |
| Entry of another wallet     | 404 `wallet.entry_not_found`                                                                                     | —                                           | —                                                             |
| Less available but no entry | 200: holds are not entries                                                                                       | The balance is right, the available is less | Wait or finish the checkout; holds are swept when they expire |
| An adjustment by staff      | 200 with the operator's reason verbatim                                                                          | The operator's own words                    | —                                                             |
| A movement the system made  | 200; `reason` is its own words, in the reader's language (`wallet.entry_reason.*`), rows written before included | "Wallet top-up", «شارژ کیف پول»             | —                                                             |
| Dates in another time zone  | `from` and `to` are instants                                                                                     | The page decides where a day begins         | —                                                             |
| No entries                  | 200, empty; summary of zeros                                                                                     | —                                           | —                                                             |

**What else changes.** Nothing. **Order and time.** New entries appear at the top while paging, never twice. **Can it be taken back.** Entries are never edited; a correction is another entry.

### J3. A customer moves credit to their other wallet

**Where they are.** Two wallets, euros and dollars.

1. They choose from, to, and an amount. There is no call that says what would arrive: the page cannot show the fee or the rate before.
2. One `Idempotency-Key`, `POST /me/wallets/{id}/transfers` with the target and `amountMinor` → 201 `{from, to, conversion}`.
3. Between currencies: the amount **and** the fee (a percent, rounded down) leave; the amount, converted at the latest rate in force, lands. `conversion` tells rate, fee and credited amount, after the fact. Same currency: `conversion` is null and there is no fee.
4. Two emails, one for each side, when they have an address.

**Result.** Two entries that name each other, in one transaction.

**If, and else.**

| What is different                     | Answer                                                                    | What the person sees | What next                                             |
| ------------------------------------- | ------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------- |
| Zero, negative or a fraction          | 400                                                                       | Field error          | —                                                     |
| Same wallet twice                     | 422 `wallet.transfer_same_wallet`                                         | Field error          | —                                                     |
| Either wallet not theirs              | 404 `wallet.not_found`                                                    | —                    | Nobody can send credit to another person here         |
| Either frozen                         | 422 `wallet.frozen`                                                       | "Frozen"             | Support                                               |
| Not enough **available**              | 409 `wallet.insufficient_funds`                                           | —                    | Less; note the fee comes on top, so "all of it" fails |
| No rate                               | 422 `wallet.no_exchange_rate` (field `toWalletId`)                        | —                    | **Dead end** until an operator enters a rate          |
| So little that it converts to 0       | 409 `wallet.invalid_amount`; nothing moved                                | —                    | More                                                  |
| The target would pass the ceiling     | 422 `wallet.amount_too_large`                                             | —                    | Less                                                  |
| Second click, same key                | The first answer again                                                    | One move             | —                                                     |
| Second click, no key                  | 201 twice                                                                 | Moved twice          | Move it back, less a fee between currencies           |
| Network lost, no key                  | Unknown                                                                   | —                    | Read the entries before trying again                  |
| Frozen between the check and the move | 422 `wallet.frozen`: the status is checked again under the wallets' locks | "Frozen"             | Support                                               |

**What else changes.** `wallet.entry.appended` for each entry; emails `wallet.debited`, `wallet.credited`.

**Order and time.** A lock per wallet; the rate is read before it, so a rate changed in that moment does not apply.

**Can it be taken back.** Only by a move back, with today's rate and fee.

## Seen as a product

1. **Fixed (F-166):** src/repositories/wallet/wallet.repository.ts — a customer's transfer or conversion checks both wallets' status again under the wallets' locks, and freezing a wallet takes the same lock, so a freeze that lands after the first check is met. An operator's own moves do not ask it.
2. **Found (F-645):** src/models/wallet/wallet.schemas.ts:53 — a customer is shown `drifted` and `driftMinor`, the instance's internal alarm.
3. No quote before a conversion (checked). Nobody should move money without seeing the rate, the fee and the result. Proposal: a read that answers what would happen, and a rate the customer accepted sent back with the move.
4. The fee is on top, so "move everything" cannot be expressed. Offer "from this amount" beside it.
5. **Fixed (#243):** a wallet the system opened is called by `wallet.title.store_credit` in the reader's language, and an operator renames every such wallet by overriding that sentence. A wallet an operator titled keeps its title [src/services/wallet/wallet.service.ts, `walletTitle`].
6. `GET /me/wallets/` writes; `GET /me/wallets/{id}` does not. A page that opens a saved link behaves differently from one that lists.
7. No list of holds: "available" is less than "balance" with no line that says why.
8. Emails only. Credit arriving on a phone-only account is silent.
9. Accounts with many movements have no download of a statement.

## Operations told here

| Operation                                | Journey | Scenario document                                                                 |
| ---------------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `GET /me/wallets/`                       | J1      | [scenario](../../endpoints/scenarios/wallet/GET_me_wallets.md)                    |
| `GET /me/wallets/{id}`                   | J1      | [scenario](../../endpoints/scenarios/wallet/GET_me_wallets_id.md)                 |
| `GET /me/wallets/{id}/summary`           | J2      | [scenario](../../endpoints/scenarios/wallet/GET_me_wallets_id_summary.md)         |
| `GET /me/wallets/{id}/entries`           | J2      | [scenario](../../endpoints/scenarios/wallet/GET_me_wallets_id_entries.md)         |
| `GET /me/wallets/{id}/entries/{entryId}` | J2      | [scenario](../../endpoints/scenarios/wallet/GET_me_wallets_id_entries_entryId.md) |
| `POST /me/wallets/{id}/transfers`        | J3      | [scenario](../../endpoints/scenarios/wallet/POST_me_wallets_id_transfers.md)      |
