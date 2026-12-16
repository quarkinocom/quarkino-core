---
id: GET /me/wallets/{id}
auth: user
feature: wallet
test: test/endpoint/wallet/wallets.test.ts
dependsOn:
  - GET /me/wallets/
settings: []
i18n: n/a
notes: "S13 (a hold) is in `test/endpoint/wallet/statement.test.ts`. Issue #855 fixed — the history's rows and its total are answered from one `where`. S8/S8b assert it. S12 carries #943's AC4: the customer door reports counter-vs-ledger drift on the same terms the admin door does."
---

# GET /me/wallets/{id} — scenarios

- **Auth:** user · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/wallets.test.ts`

## A foreign wallet is 404, never 403

`getWalletForCustomer` refuses on `summary.wallet.ownerUserId !== userId` with the same
`wallet.not_found` a missing wallet gets. That is the right choice and it is worth stating why: a
wallet id is opaque and would have to be guessed, so a 403 would confirm to a guesser that the id is
real. S3 asserts the two refusals are **byte-identical**, not merely both 404 — a message that
differed would leak the same fact the status code was chosen to hide.

**Measured:** deleting the owner check turns S3 red.

## The total counts the set the rows were drawn from — issue #855

```
GET /me/wallets/{id}                          → entries 3, total 3
GET /me/wallets/{id}?createdFrom=2030-01-01   → entries 0, total 0   (was: total 3)
```

The defect was not a call-site slip. `listWalletEntries(walletId, opts)` applied the resolved
`where`; `countWalletEntries(walletId)` had **no filter parameter at all**, so the signature could
not express the filter even if a caller wanted to pass it. The count was of the whole ledger while
the rows were of the filtered set, and the pager built on that total offered pages that were all
empty. `getWalletDetailForAdmin` had the same pair, so the operator's view was wrong in the same
way.

**The repair is one function, not one parameter.** `listWalletEntriesPage(walletId, opts)` builds
the `where` **once** and spends it on both the `findMany` and the `count`. `countWalletEntries` and
`listWalletEntries` were **deleted** rather than given a filter argument: an optional parameter
leaves the defect available to the next caller who forgets it, and a third call site would recreate
it silently. With the pair gone there is no way to spell the wrong thing.

**Why nothing caught it.** `test/endpoint/_meta/list-filter-contract.test.ts` checks that a paginated
list _declares_ its filters and _forwards_ the whole query to its handler. This route did both
correctly — which is exactly why the rows narrowed. The rule watches the query going in; nothing
watches the count coming out. A registry rule at the pair site was considered and measured: of the
**40** list+count pairs in `src/`, **35** delegate to repository functions and so cannot be compared
textually at all. See `docs/milestones/wave5-money.md` §9.5 — the paired function is the structural
answer the rule could not be.

**Measured:** restoring the unfiltered count (`count({ where: { walletId } })`) turns S8, S8b and the
admin door's S2b red.

## The customer is told when the counter and the ledger disagree (#943)

#943's AC4 asks explicitly what the **customer** read should do about a drifted balance, and the
answer is: the same thing the admin read does. Not because a customer can act on it — they cannot —
but because `balanceMinor` and `settledMinor` were **already both on this response**. Every client
could already compute the disagreement and none was told it was one. Withholding a conclusion whose
two premises are both published is not discretion; it is a client-side reimplementation waiting to be
written differently by each caller.

What actually protects the customer is elsewhere and is asserted with it: `availableMinor` is
settled − held, so a counter that overstates buys nothing. Whether a storefront renders `drifted` is
the storefront's decision, and this endpoint is not the place to make it for them.

S12 drives a wallet whose counter was pushed to 999 999 behind the service's back; S12b is the
control, so a flag that always fired could not pass. The decision, the measured cost and the write
path's untouched 409 are written up on `GET /admin/wallets/{id}`.

## The history is the customer's audit trail

Which is why S2 asserts the ledger row count beside the response, and why the sort scenario (S7)
checks that ascending is the exact reverse of descending rather than checking one order. A history
that silently dropped an entry would still look ordered.

| #    | Given / When                                                   | Then                                                                                        | Class              |
| ---- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------ |
| S1   | a wallet with no entries                                       | 200; an empty ledger and `total` 0 — not an error                                           | happy              |
| S2   | a second input — a wallet with three credits                   | 200; newest first; balance 6 000; three ledger rows exist                                   | happy + round-trip |
| S3   | 🔴 another customer's wallet id, then an id that never existed | 404 both, and the two bodies are **identical**                                              | ownership          |
| S4   | no cookie, then a garbage token                                | 401 both times                                                                              | unauth             |
| S5   | `page=0`, `pageSize=0`                                         | 400 each, naming the field                                                                  | list               |
| S6   | `page=1&pageSize=2`, then `page=99`                            | two rows then none; `total` stays 3 both times                                              | list               |
| S7   | `sort=createdAt` versus `sort=-createdAt`                      | one is the exact reverse of the other                                                       | list               |
| S8   | 🔴 `createdFrom=2030-01-01` on a wallet with three entries     | rows narrow to none **and so does `total`** — issue #855                                    | list               |
| S8b  | 🔴 a boundary that keeps exactly one of three entries          | one row, `total` 1, and page 2 is empty — `total: 0` cannot fake this                       | list               |
| S9   | 🔴 the serialised body                                         | no credential material, no `ownerUserId`, no user id                                        | pii                |
| S10  | any read                                                       | `cache-control: no-store`                                                                   | happy              |
| S11  | 🔴 the `wallet` feature off                                    | 404 — and the wallet and its ledger **survive** the toggle                                  | feature-gate       |
| S12  | 🔴 the counter pushed away from the ledger                     | `drifted: true`, `driftMinor` names the gap, `availableMinor` follows the ledger — **#943** | round-trip         |
| S12b | a wallet whose counter agrees with its ledger                  | `drifted: false`, `driftMinor: 0`                                                           | round-trip         |
| S13  | a wallet with an active hold (M80 T80.4 AC6)                   | `availableMinor` is the balance less the hold; `balanceMinor` is unchanged                  | happy              |

**Not applicable:** `validation` beyond the list bounds, `forbidden` (S3 is the refusal), `conflict`
(idempotent read), `locale` (a ledger `kind` is a canonical enum, not display text), `round-trip` in
the write sense (this endpoint writes nothing; S2 and S11 read the rows back all the same),
`ratelimit` (the `authenticated-read` tier — see `GET_me_wallets.md`).
