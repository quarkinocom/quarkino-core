---
id: GET /admin/wallet/deposits/
auth: admin
feature: wallet
test: test/endpoint/admin/wallet-deposits.test.ts
dependsOn:
  - POST /me/wallets/{id}/deposits
settings: []
i18n: n/a
notes: "M81 T81.10. Every wallet's deposits by cursor, behind `wallet_deposits.list`. 🔴 Instance-wide: the wallet has no organisation (owner, 2026-08-24), so the list is narrowed by a permission and by nothing else. `method` matches what the payments module said when it took the attempt."
---

# GET /admin/wallet/deposits — every wallet's top-ups, for staff

- **Auth:** admin (`wallet_deposits.list`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-deposits.test.ts`

`GET /admin/wallets` lists wallets, and a deposit could be found there only by somebody who already
knew whose it was. How many the filters match is `GET /admin/wallet/deposits/count`. A desk is asked the other way round: "a top-up of
fifty thousand, yesterday evening, by card to card, where is it". This is every deposit of the
instance, newest first, by cursor, narrowed by `status`, `userId`, `productKey`, `method` and the
instants `from` (inclusive) and `to` (exclusive) it was opened between. Each row is what its owner
reads (`GET /me/wallets/{id}/deposits`) and `userId`, whose wallet it is.

## Who may read it

`wallet_deposits.list`, a permission of its own, reached three ways:

- `wallet_deposits:view`, the whole grant of a desk that finds a top-up and opens no account. S8
  holds it alone and is refused `GET /admin/wallets`.
- `users:manage` and `users:read`, read-only: both already read a wallet and its entries through
  `users.view`, and this is the same right asked across wallets. S8 expands each and reads the list
  with each.
- Nothing else. A holder of `payments:review`, who decides the payments in the queue, is 403 here
  (S7): deciding a payment is not reading every wallet's deposits.

## 🔴 It is not narrowed by an organisation

The wallet is instance-wide by the owner's decision of 2026-08-24: one balance across the instance,
and its deposits with it (`WalletDeposit` is declared global in `src/modules/wallet/models.ts`). So
the organisation leakage matrix has no row for this list, and an operator whose grant is scoped to
their own organisation reads what an unscoped one reads, as on `GET /admin/wallets`. The milestone's
acceptance criterion asked for the opposite; it is recorded as contradicted by that decision and
left for the owner, not built here.

## Every filter has rows on both sides

Two people, four deposits each. A filter that was ignored answers eight; one that matched too much
answers the other person's as well. `method` is the key the payments module named when it took the
attempt (the method the payer chose, or the provider where they chose none), kept on the deposit:
a store is not a method, and `?method=<a store's key>` matches nothing (S5). A deposit opened
before 2.0.0 recorded no method and is not matched.

| #   | Given / When                                                             | Then                                                                                         | Class      |
| --- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 `wallet_deposits:view`; two people's deposits (AC4)                   | 200; the eight, each with `userId`; the refused one with its payment and reason              | happy      |
| S2  | `status` = `PAID`, `FAILED`, `REVERSED`, `SUPERSEDED`                    | both people's deposits in that state; an empty page for the last                             | list       |
| S3  | 🔴 `userId` = one person, the other, nobody                              | that person's four and nobody else's; an empty page                                          | list       |
| S4  | `productKey` = each product, then a key no deposit bought                | the deposits that bought it, by the key it had then; an empty page                           | list       |
| S5  | 🔴 `method` = each payment method, then a store's key                    | the deposits paid through it; none for a store; the column read back                         | list       |
| S6  | `from`/`to` at the fixture's instants; a backwards range; a non-date     | `from` inclusive, `to` exclusive; 400 `wallet.invalid_range`; 400 naming `from`              | list       |
| S7  | 🔴 filters combined; then `limit=3` followed to the end                  | the intersection; eight rows, each once, newest first across the pages                       | list       |
| S8  | `payments:review` alone; a customer; nobody; a person's own cursor       | 403; 403; 401; 400 `pagination.invalid_cursor`                                               | forbidden  |
| S9  | 🔴 `users:manage`, `users:read`, a super-admin; the narrow grant's reach | 200 each; `wallet_deposits:view` expands to the two reads and is 403 on `GET /admin/wallets` | forbidden  |
| S10 | an undeclared query; `limit=101`; `status=paid`                          | 400 each                                                                                     | validation |

**Not applicable:** `notfound` (a collection), `conflict` and `round-trip` (a read), `ownership`
(staff read every wallet's; S3 is the filter), `locale`, `pii` (a deposit carries ids and amounts,
and `userId` is the point of the list), `ratelimit`.
