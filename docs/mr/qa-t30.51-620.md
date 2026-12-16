# T30.51 — admin wallets

Endpoint QA for the six staff endpoints over store credit: open a wallet, list and read one with its
history, freeze or reactivate it, adjust it, and the one-off backfill. Closes #620.

30 scenarios, 28 green, 2 skipped. Six scenario documents under
`docs/endpoints/scenarios/admin-wallets/`; tests in `test/endpoint/admin/wallets.test.ts`.

## Acceptance criteria

Three hold, two do not.

- **AC1 — an adjustment requires a reason and is audited; a self-credit is refused.** The first two
  clauses hold: the reason is required by the schema, and the audit row names the admin, the wallet,
  the amount, the direction and the owner. **The self-credit refusal does not exist** — #942.
- **AC2 — a frozen wallet refuses spending at checkout while remaining readable, and reactivating
  restores it, proved through the checkout path.** Holds, and **it was covered nowhere.**
  `wallet-checkout.test.ts` carries partial coverage, full coverage, concurrency, refunds, cashback
  and currency mismatch, and contains no frozen scenario at all. Proved here by driving a real
  `POST /checkout` in both states.
- **AC3 — backfill is idempotent, asserted over the rows.** Holds. 0 → 3 → 3.
- **AC4 — the whole plugin is feature-gated; with the flag off every endpoint 404s and the nav item
  is absent.** Holds, all six plus the navigation.
- **AC5 — balances are recomputed from the ledger so a drifted counter is surfaced rather than
  displayed.** **Does not hold** — both reads display the counter. #943.

## Defects filed

| issue                                                                         | severity              | what                                                                                                 |
| ----------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------- |
| [#942](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/942) | high, security-review | an admin can credit their own wallet; AC1's self-credit refusal does not exist                       |
| [#943](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/943) | medium                | the admin reads display the materialised counter, so a drifted balance is shown rather than surfaced |

On **#942**, the detail worth carrying: the audit row already holds both operands and compares
neither — `actorId` and `metadata.ownerUserId` are the same id on one row. So it is a missing check
rather than missing information, and it is invisible in an audit review, because spotting it means
noticing that two id fields match and nothing draws attention to that. Store credit is a tender at
checkout, so this converts a user-administration capability into money. Related and noted on the
issue: these endpoints are gated on `users.list` / `users.create` / `users.view`, not a finance
capability.

On **#943**, what makes it a defect rather than a design choice sits inside the same module. The
repository has a helper documented as _"The authoritative settled balance: Σ credits − Σ debits,
straight from the ledger"_ and a guard refusing any **write** where the counter and the ledger
disagree. The invariant is defended where it is established and trusted where it is displayed. Drift
is caught on the next balance-changing operation — and for a frozen, dormant or under-investigation
wallet, which are exactly the ones opened during reconciliation, that operation never comes. The list
and the detail agree with each other, because both read the same column, so nothing an operator can
see disagrees with anything else.

## Behaviour recorded rather than filed

**`GET /admin/wallets/` writes.** It provisions the customer's default wallet as a side effect, so the
list is never empty and reading a customer's wallets is what creates their first. That is how
_"no user without a wallet"_ is kept true and it is deliberate. Pinned with a row count before and
after, because a caching layer, a read-replica route or a `HEAD` optimisation would each break the
invariant silently, and none of those changes would look like it touched wallets.

## Sabotage

Three runs, each restored with `git checkout --` against an explicit path and verified byte-identical
to HEAD afterwards.

| broken                                              | result                                                                                         |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| both frozen filters in `resolveCheckoutWallet`      | **red** — `a frozen wallet must contribute nothing: expected 50000 to be +0`                   |
| the route-level `featureGated("wallet", …)` wrapper | **red** — `GET /admin/wallets/ should not exist while the flag is off: expected 200 to be 404` |
| `ensureWallet`'s existing-wallet pre-check          | **green**                                                                                      |

The third is the enforced-twice shape again, and the second time this lane has met it. `ensureWallet`
pre-checks for the row _and_ catches P2002, so deleting the pre-check changes no result — the catch
holds idempotence by itself. The backfill scenario therefore proves _that a second run creates no
duplicates_, not that the pre-check runs. Both layers are genuinely redundant, which is the right
design for something that races, and it is also the reason no scenario here can distinguish them.

## Fast check

| step                                  | result                          |
| ------------------------------------- | ------------------------------- |
| `npm run typecheck`                   | clean                           |
| `npx vitest run test/endpoint/admin`  | 57 files, 920 passed, 2 skipped |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed            |

The area suite's two skips are this file's two. Verified from the run's own JSON that
`wallets.test.ts` was among the 57 files and contributed 30 scenarios, 28 passed and 2 skipped —
the default reporter names only failing files, so a file that silently failed to match the glob
would leave a green summary indistinguishable from this one.

## Skipped scenarios

| scenario                                                                       | issue |
| ------------------------------------------------------------------------------ | ----- |
| `POST /admin/wallets/{id}/adjust` S6 — an admin cannot credit their own wallet | #942  |
| `GET /admin/wallets/{id}` S4 — a drifted counter is surfaced, not displayed    | #943  |

Both are written the way the acceptance criterion asks. The complementary scenarios that pin today's
behaviour are **not** skipped, so the day either is fixed, the pinned pair fails and says so.

## Coverage referenced rather than repeated

- `wallet-admin.test.ts` — opening a named wallet and reading it with history, freeze/reactivate being
  audited, the backfill, the 403 without `users:manage`.
- `wallet-surface.test.ts` — the customer surface, auto-provisioning, the gate on `/me/wallets`, an
  adjust with no reason refused, a debit beyond the balance refused with the balance staying
  non-negative.
- `wallet-checkout.test.ts` — everything about paying with store credit except the frozen case.
