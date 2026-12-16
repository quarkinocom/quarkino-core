# T30.19 — Customer wallet & tax profile

Endpoint QA for the six customer wallet and tax-profile endpoints. Closes #588 (lane L2).
No file outside lane L2 was touched.

## Coverage

| Endpoint                          | Document                                 | Test                          | Scenarios |
| --------------------------------- | ---------------------------------------- | ----------------------------- | --------: |
| `GET /me/wallets/`                | `wallet/GET_me_wallets.md`               | `wallet/wallets.test.ts`      |         9 |
| `GET /me/wallets/{id}`            | `wallet/GET_me_wallets_id.md`            | `wallet/wallets.test.ts`      |        11 |
| `POST /me/wallets/{id}/deposits`  | `wallet/POST_me_wallets_id_deposits.md`  | `wallet/deposits.test.ts`     |        10 |
| `POST /me/wallets/{id}/transfers` | `wallet/POST_me_wallets_id_transfers.md` | `wallet/transfers.test.ts`    |        10 |
| `GET /me/tax-profile/`            | `profile/GET_me_tax_profile.md`          | `account/tax-profile.test.ts` |         5 |
| `PUT /me/tax-profile/`            | `profile/PUT_me_tax_profile.md`          | `account/tax-profile.test.ts` |         9 |

## The fast check

```
npm run typecheck                        four tsconfigs, clean
npx vitest run test/endpoint/wallet       3 files,  40 tests passed
npx vitest run test/endpoint/account      8 files, 145 tests passed
npx vitest run test/endpoint/_meta/      21 files, 146 tests passed
```

54 of those tests are this bundle's. `perf` is omitted from all six documents — every one is
benchable and none has been benched, which is the coordinator's manifest to pick up.

## 🔴 Acceptance criterion 4 was stale, and this MR does the opposite of what it said

The issue said:

> ⚠️ This bundle overlaps the wallet concurrency defect tracked as **#119**. Any overdraw scenario
> written here must be linked to that issue and skipped rather than weakened if it is still open.

**#119 is closed and `status::done`**, and the fix is in the code rather than only in the label:
`wallet.repository.ts` takes `pg_advisory_xact_lock(hashtext('wallet:<id>'))` per wallet and asserts
the materialised `balanceMinor` against `ledgerSettledSum` before writing. So the overdraw scenario
(`transfers.test.ts` S6) is **asserted, not skipped**.

Worth stating plainly, because this class of stale instruction is the dangerous one: an instruction
to _skip_ is the only kind that leaves no trace when it goes stale. A stale instruction to assert
something fails loudly the moment it is wrong. A skipped scenario linked to a closed issue reads as
diligence for ever and tests nothing.

The coordinator swept the other 121 open M30 issues for the same shape; this was the only one, and
the breakdown has been corrected at source.

## Defect found

### 🔴 #855 — wallet history total ignores the filter its rows are narrowed by

```
GET /me/wallets/{id}                          → entries 3, total 3
GET /me/wallets/{id}?createdFrom=2030-01-01   → entries 0, total 3
```

`listWalletEntries` applies the resolved `where`; `countWalletEntries(walletId)` has no filter
parameter, so the signature cannot express it. `getWalletDetailForAdmin` has the same pair, so the
operator's view is wrong in the same way. A pager built on `total` offers pages that are all empty.

**Why nothing caught it.** `test/endpoint/_meta/list-filter-contract.test.ts` checks that a paginated
list _declares_ its filters and _forwards_ the query. This route does both correctly — which is
exactly why the rows narrow. The rule watches the query going in; nothing watches the count coming
out. The issue suggests a rule of its own, mechanically checkable: a `count` beside a `findMany`
whose `where` is not the same expression.

**Not fixed.** A shared repository function on a money surface, so `parallel-sessions` rule 4.
`wallets.test.ts` S8 asserts it as it behaves with the issue linked and a failure message telling the
next reader to invert the assertion.

## Nothing was skipped

Every scenario runs. The one defect is asserted as it behaves, with the issue linked in the test and
in the scenario document.

## Sabotage — every 🔴 claim proved able to fail

Each applied at an anchor asserted unique, run, then restored with `git checkout -- <explicit path>`.

| Sabotage                                                   | Went red                |
| ---------------------------------------------------------- | ----------------------- |
| `getWalletForCustomer` drops its owner check               | wallet-detail S3 only   |
| the arriving transfer leg is one minor unit short          | transfers S1, S2        |
| the deposit credits on intent instead of on confirmation   | deposits S1, S2         |
| the customer tax schema takes `additionalProperties: true` | tax-profile PUT S7 only |

Two worth keeping:

- **A one-penny leak is caught, and only by the ledger.** `balanceMinor` is materialised, so a bug
  that updated both balances consistently while writing one leg would satisfy a balance check and
  leave the audit trail lying. `transfers.test.ts` S1 sums the signed `WalletLedgerEntry` rows and
  asserts zero, which is what the bundle's criterion asks for and why it asks for it.
- **The self-exemption guard is one schema keyword.** Flipping `additionalProperties` to `true` turns
  a 400 into a silently ignored `taxExempt` and nothing else in the suite notices. S7 is filed under
  `forbidden` rather than `validation` deliberately: the status is 400 and the question is _may this
  actor decide this?_ — reading it as validation is how it would come to be "fixed" by widening the
  schema.

## Two checks that found nothing, recorded so they are not redone

- **The wallet gates are on the right flag.** Both `/me/wallets` and `/admin/wallets` are
  `featureGated("wallet", …)` and the nav item declares `feature: "wallet"`. Checked because the cart
  lane found the coupon routes gated on `cart` rather than `coupons` (#839), and a gate on the wrong
  flag looks identical to a correct one right up until somebody switches the feature off.
- **`/me/tax-profile` is ungated, and consistently so.** The feature registry has no `tax` key at
  all and `/admin/tax` is ungated for the same reason. If a `tax` feature is ever added, these are
  the two routes that must be wrapped.

## A fixture note worth reusing

`PaymentTransaction.providerRef` is `@unique`, so a Stripe double returning one constant intent id
makes the **second** deposit in any test 500 on a constraint violation — which reads exactly like
"you cannot start two top-ups" and is purely an artefact of the double. It cost this bundle a false
positive before it was diagnosed. Any test that starts two payments needs distinct provider refs.

## On existing coverage

`test/integration/wallet-{surface,deposit,transfer}.test.ts` already hold the flow-level invariants —
the value-conserving transfer's arithmetic, the cross-currency rate and fee on both legs, the
idempotent deposit credit, the failed payment that never credits. These endpoint tests reference them
rather than writing second copies, and own instead what those do not hold: the validation envelope
with `details.fields`, the 401 pair, pagination and sort bounds, the leak check, the feature gate, and
ownership asserted at the endpoint rather than at the service.
