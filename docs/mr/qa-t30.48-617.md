# T30.48 — Sale-rule panels & currencies

Closes #617

Nine endpoints: three on a content type's sale-rule panels, six on the currency registry and its
exchange rates. Scenario documents under `docs/endpoints/scenarios/admin-sale-rules/` and
`docs/endpoints/scenarios/admin-currencies/`, tests in
`test/endpoint/admin/currencies-and-sale-rules.test.ts`.

## What already exists, and is deliberately not rewritten

Both halves have thorough subject-matter files, and between them they already meet **AC1 and AC2**.

`admin-sale-rules.test.ts` — the descriptor and provenance, the panel locale, dependency gating,
capability filtering **per panel**, the range refusal that persists nothing, the unknown-key refusal,
the unmet-dependency refusal, 403 rather than a field message for an unseen panel, the stale-read
refusal, one audit row carrying only the changed keys, the cache bust, and the preview's "writes
nothing at all" and "rejects a candidate the save would reject".

`admin-currencies.test.ts` — adding a currency with rows alone, zero-decimal currencies, the
malformed code, the duplicate, moving the default without ever leaving two, refusing to leave none,
refusing to deactivate one the money depends on or the default, locking the minor unit once money
exists, the absence of a delete route, the audit, and the public surface omitting a deactivated
currency.

Referenced from the scenario documents, not repeated. What this file adds is the endpoint contract
around them, AC3's uncovered half, and AC4 — which nothing reached.

## 🔴 AC4's second half has no mechanism to test

> A rate write is effective-dated and the newest rate wins; conversions fall back to the documented
> behaviour when the newest rate is stale.

The first half is real and now asserted: `findLatestExchangeRate(from, to, at)` takes the newest row
with `effectiveAt <= at`, so the newest rate **already in effect** wins, a future-dated rate is
scheduled rather than in force, and a second write for a pair appends a second **row**. The
observations are written **out of date order** on purpose — "newest wins" read as "the last one
written" passes against a fixture inserted in order and fails the first time an operator backfills a
correction, which is exactly when the answer matters.

**The second half describes something that does not exist.** There is no staleness threshold
anywhere: no maximum age, no stale flag, no age-triggered fallback. A rate from years ago is used
exactly as this morning's would be. The scenario records that with a message saying what a change
would mean rather than asserting a guard that is not there.

## 🔴 Two conversion paths, two contracts, and the documented one has no caller

A reader asking "what happens when there is no rate?" finds `convertForDisplay` first, because it
answers in so many words:

> Returns `null` when no rate exists for the pair: the caller then shows the transaction currency
> only. A missing rate must never become a zero or a guess.

and it carries `rateUsedAt` "so a stale conversion is explainable". **It has no production caller** —
only its own unit test.

The live path is `price.service` building `ctx.rate` and `price-resolver`'s `convertOrKeep`, which
with no rate returns the amount in the **base** currency marked `source: "base"`. Both are honest.
They are not the same contract, and the live one carries no `rateUsedAt`, so a conversion made with a
two-year-old rate is indistinguishable from one made this morning. What protects the buyer there is
`approximate: true` and a `transactionCurrency` stating what the shop will actually charge.

Filed as **#980** — the gap is operator-facing observability on a money display, not a wrong figure.
`PriceContext.rate` already carries the observation's `at`; `ResolvedPrice` simply does not pass it
on, so the fix is small. The larger question the issue asks is which of the two contracts the system
means, because a reader looking for the behaviour finds the dead one first: its docblock is the only
place the intent is written down.

## 🔴 AC3's scenario was vacuous, and the sabotage is what said so

> Disabling a currency removes it from `GET /config/` and from catalog pricing without breaking
> orders already placed in it.

The public half is covered next door. The uncovered half is **catalog pricing**, which reads the
registry `getCurrencyConfig` caches and `editCurrency` busts.

The first draft deactivated the currency and then read the config, and it **passed for the wrong
reason**: nothing had read the config beforehand, so there was no cache entry to go stale, and the
assertion would have passed against an implementation that never busted anything. It now reads the
config first, asserts the currency is in the cached registry, deactivates, and reads again. Removing
`bustCurrencyCache()` reddens the fixed version; against the first draft it did not.

Third member of the family this lane has been collecting: **state that outlives the thing you think
resets it** — Redis surviving `resetDatabase`, the report cache surviving it, and the currency
registry here. The question that finds the next one is not "what does `resetDatabase` truncate" but
**"what did this test read that is not in Postgres"**.

## ⚙️ AC1 holds structurally, and saying so is worth more than inventing a sabotage

`previewSaleRulesForAdmin` resolves the current rules, validates the candidate, builds a
before/after and returns it. **There is no write call in the function.** Making the scenario fail
would mean adding one, which tests the author's imagination rather than the code. Marked ⚙️: a
regression guard, not a proof.

What it adds over "writes nothing at all" next door is the criterion's own wording — it serialises
the type's whole `config` before and after and compares the strings, which catches a write that set
a key back to the same value and left a different serialisation behind.

## 🔴 The response shape that failed the test on its first run

`GET /admin/currencies/{code}` returns the currency **unwrapped**. The list wraps in `currencies`,
and every neighbouring single-record read in this admin wraps in a named key — `{ group }`,
`{ priceList }`, `{ profile }`. This one does not, so a client written to the house style reads
`.currency` and gets `undefined`. That is precisely how the assertion failed before it was corrected,
which is why the shape is pinned rather than quietly accommodated.

Not filed: it is a response shape, changing it is a breaking change, and the scenario's job is to
make it explicit rather than to argue for a different one.

## Four permissions, one grant

The currency router declares `currencies.list`, `.view`, `.create` and `.edit`. All four are actions
on `currencies`, which `settings:manage` carries with MANAGE, so every holder has all four and **no
actor-driven test can separate them** (#956). Re-guarding any of these routes with any other of the
four is invisible to this file. The scenarios assert the refusal that exists — an actor without
`settings:manage` is denied — and claim nothing more. Stated explicitly because an earlier bundle in
this lane shipped a guard sweep whose preamble claimed more than the sweep established.

## Sabotage log

| Sabotage                                                | Reddened                                   |
| ------------------------------------------------------- | ------------------------------------------ |
| the `effectiveAt: { lte: at }` bound on the rate lookup | the future-dated scenario                  |
| `bustCurrencyCache()` removed from `editCurrency`       | AC3 — **only after the vacuity was fixed** |

The second row is the one worth keeping. The same sabotage against the first draft of that scenario
changed nothing, and the scenario stayed green. A sabotage that fails to redden is not always a
statement about the code; sometimes it is a statement about the test.

## Checks

```
npm run typecheck                    4 tsconfigs · clean
npx vitest run test/endpoint/admin   517 files · 2172 tests · 2090 passed · 82 skipped · 0 failed
npx vitest run test/endpoint/_meta    43 files ·  146 tests ·  146 passed ·  0 skipped · 0 failed
```

Read from each run's JSON, not the summary line — the default reporter names only failing files, so
a file that never matched the glob gives a green summary indistinguishable from a correct one:

```
endpoint/admin/currencies-and-sale-rules.test.ts -> passed, 41 scenarios
```

One command at a time, with nothing else of mine on the database. Two vitest runs in one worktree
share `<db>_w1..wN` — the names are per WORKER, not per RUN — so a second run truncates the first
one's tables and scatters `PrismaClientKnownRequestError`s across files the branch never touched.

The area total moved from 2189 on the previous branch to 2172 here, which is the arithmetic working:
that branch carried `customer-groups.test.ts` at 58 scenarios, this one carries
`currencies-and-sale-rules.test.ts` at 41, and 2189 − 58 + 41 = 2172. Worth checking rather than
noting, because a total that drops for an unexamined reason is how a silently skipped file hides.

Branch cut from `origin/main` at `90449f37`, which is still current.
