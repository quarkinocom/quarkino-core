---
id: GET /admin/wallets/{id}
auth: admin
feature: wallet
test: test/endpoint/admin/wallets.test.ts
dependsOn: [POST /admin/wallets/]
settings: []
i18n: error messages only
notes: "#943 fixed — the counter is still shown and the response now says whether it agrees with the ledger (`drifted`, `driftMinor`), and a read that finds a disagreement logs it. The history's `total` is filtered with its rows (#855, asserted here on its own door)."
---

# GET /admin/wallets/{id} — one wallet, and the number an operator believes

- **Tier:** 3 · **Auth:** admin (`users.view`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallets.test.ts`

## The balance has two sources, and the read now says whether they agree (#943)

Acceptance criterion 5: _"Balances shown here are **recomputed from the ledger** rather than read from
the materialised counter, so a **drifted counter is surfaced rather than displayed**."_

Two shapes satisfy those words — replace the counter with the recomputed figure, or show the counter
and report the disagreement — and the second was taken. `docs/milestones/wave5-money.md` §9.6 carries
the decision; the short version is that the counter is the column the write path guards, and an
operator reconciling a wallet needs to see the wrong number in order to correct it. A read that
silently substituted the right one would hide the thing being reconciled.

Measured — credit 5000 through the API, then move the counter behind the service's back:

|                  | before   | after                                          |
| ---------------- | -------- | ---------------------------------------------- |
| `balanceMinor`   | 999999   | 999999 — unchanged, and that is the point      |
| `settledMinor`   | 5000     | 5000                                           |
| `drifted`        | _absent_ | **true**                                       |
| `driftMinor`     | _absent_ | **994999** (positive = the counter overstates) |
| `availableMinor` | 5000     | 5000 — settled − held, never the counter       |

**The premise the issue was written on was half stale, and reading the code first is what found it.**
`settledMinor` was **already** recomputed from the ledger on every read and already on the wire
beside `balanceMinor` — `getWalletSummary` calls `ledgerSettledSum`, which is documented as _"the
authoritative settled balance … straight from the ledger"_. So the recompute was never missing. What
was missing was the **comparison**: two numbers published side by side, and nothing saying they were
meant to be equal. That also disposes of the cost objection in the plan's §6.1, because the per-row
aggregate on the list was already being paid.

**Where the comparison lives.** In `getWalletSummary`/`summariseWallet`, where both operands are —
not at each caller. Every reader of a wallet goes through it, so a surface added later cannot forget
to make the comparison. Same structural move as #855's rows and total.

**And it does not wait for an operator to look.** A flag on a response is only seen if somebody opens
that wallet, and the wallets this happens to are the frozen, dormant and under-investigation ones
nobody opens — which is the issue's actual complaint. So a read that finds drift also logs it at
`warn` with the wallet, the owner, both figures and the delta. `warn` rather than `error` because the
spendable figure is still right.

**The write path is untouched.** `appendEntry` still refuses to move money across a disagreement with
`wallet.balance_drift` (409). S4b asserts it, because a read-side report that had quietly relaxed the
write-side refusal would have opened the hole it was written to close — and nothing tested that
refusal before.

**Measured cost (AC5), not estimated.** A 50-wallet page, 20 ledger entries each, local Postgres,
median of nine runs after a warm-up:

| shape                                      | median       | statements per row |
| ------------------------------------------ | ------------ | ------------------ |
| counter only, no recompute                 | 7.7 ms       | 0                  |
| recompute, re-reading each row by id       | 17.6 ms      | 3                  |
| recompute, reusing the row already fetched | 17.8–22.0 ms | 2                  |

So the recompute costs roughly **10 ms on a 50-row page** and is the price of the whole feature —
already being paid before this task. Dropping the redundant per-row `findUnique` (`summariseWallet`
takes the row the list already read) did **not** show up in latency: the per-row statements run in
parallel and Postgres is not the bottleneck at this size. It cuts the page from 3N+2 statements to
2N+2, which is an argument about connection-pool pressure, not a measurement — recorded as such.

## The history's total is asserted here, not inferred from the customer's door (#855)

Both doors read the wallet ledger, and both were wrong in the same way: `listWalletEntries` took the
resolved `where` and `countWalletEntries(walletId)` had no filter parameter at all. They now share
`listWalletEntriesPage`, which builds the `where` once and spends it on the `findMany` and the
`count` — and the two single-purpose functions were deleted, so the pair cannot be re-formed.

S2b asserts the property **on this endpoint**, not by appeal to the shared function. "They share
code" is exactly the assumption that let one of the two be wrong without anyone noticing; the same
sharing that makes a repair reach both surfaces makes a regression reach both. Same property, own
assertion, including the boundary that keeps exactly one of three rows — the case a count that broke
outright cannot fake.

## Absent is 404, and there is no tombstone

S2 covers a fabricated id. There is no soft delete on this model.

| #   | Given / When                                                  | Then                                                                             | Class              |
| --- | ------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------ |
| S1  | a wallet with one credit                                      | 200; the balance and the ledger entry come back together                         | happy              |
| S2  | a fabricated id                                               | 404 `NOT_FOUND`                                                                  | notfound           |
| S2b | 🔴 `createdFrom` narrowing three entries to none, then to one | rows and `total` narrow together — **#855**                                      | list               |
| S3  | 🔴 the counter drifted away from the ledger                   | the counter is still shown, and `drifted`/`driftMinor` name the gap — **#943**   | round-trip         |
| S3b | a wallet whose counter agrees with its ledger                 | `drifted: false`, `driftMinor: 0` — the control against a flag that always fires | round-trip         |
| S4  | 🔴 the same, read as **AC5** asks                             | the wrong figure is not presented as sound; `availableMinor` follows the ledger  | round-trip         |
| S4b | 🔴 an adjust attempted on the drifted wallet                  | **409** `wallet.balance_drift`, and the ledger is unmoved — AC6                  | conflict           |
| S5  | no cookie; an admin without `users:manage`; a customer        | 401, 403, 403                                                                    | unauth + forbidden |

**Not applicable:** `validation` (the id and the history's bounds are the only inputs; the bounds
are the shared list contract's, asserted on `GET /me/wallets/{id}`), `ownership`,
`locale`, `pii` (a wallet holds no personal data beyond its owner id), `ratelimit`.
