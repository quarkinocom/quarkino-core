# M55 — Pricing History, Coupon Rulebooks & Demand Signals

Round 6, lane B. Branch `feat/m55-pricing-history-demand`, worktree database `qc_r6b`, Redis 6395,
migrations `20260903200000`–`20260903209999`, bundle ids `T30.140`–`T30.144`.

**Status: approved. All ten decisions ruled 2026-09-02; building.**

Worktree provisioned in place (not via `scripts/worktree/new.sh`, which would have created
`../qc-wt<n>` from the main checkout): `qc_r6b` and `qc_r6b_test` created, Redis on 6395,
`prisma generate` and `migrate deploy` run against both databases, and
`test/harness/worker-isolation.test.ts` **passed 4/4 with `EXIT=0`, with `qc_r6b_test` named in its
output** — checked, not assumed, because a worktree pointed at another checkout's database truncates
its tables.

## Commits

| commit        | what                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------- |
| `84322b0a`    | the M55 breakdown — `docs/milestones/M55-pricing-history-demand.md`                       |
| `d43adbbd`    | the ten rulings folded in, and the three conditions that became acceptance criteria       |
| `b1cf3f1d`    | **T55.1a** — `EntryPriceHistory`, its migration, four registries, 16 tests                |
| `1ac69684`    | the three T55.1a guards, each verified against broken code                                |
| `0834ea71`    | a false negative of mine withdrawn, and the reason it was made kept                       |
| `6e9641d0`    | **T55.1b** — the atomic fold, the write path, the 6-hourly sampler, 31 tests              |
| `307d3725`    | the race assertions corrected — `samples` first, and each figure labelled by its writer   |
| `40b13dab`    | the admin path proved to hand the fold its transaction (AC12), in its own file            |
| `0d7b14c6`    | the three T55.1b guards recorded, including the break that failed on the wrong assertion  |
| `90a10015`    | **T55.1c** — the opening bar: a paged sweep, a dry run, and `DO NOTHING` on a real bar    |
| `037b16db`    | AC4's untouched bar asserted before the count that reports it                             |
| `cd2f0e10`    | the three T55.1c guards, verified against broken code                                     |
| `6bba77af`    | the commits table repaired                                                                |
| `6b960fec`    | **T55.2a** — bot classification at record time: the dual pass, `is_bot`, 31 tests         |
| `a5470880`    | AC3 made to state the property that makes it discriminate                                 |
| `50ba5555`    | the T55.2a deny-list sabotage recorded, and the two runs it took                          |
| `f2881a21`    | the commit hashes reconciled against `git log`                                            |
| `cc04710c`    | **T55.2b** — the discontinuity: a nullable column, a date that travels, 9 tests           |
| `05a9a7c8`    | the three T55.2b guards                                                                   |
| `e4653eda`    | one definition of what a price bar is, shared by both writers                             |
| `a99a9535`    | the notification event count flagged as baseline-dependent                                |
| `3c863ea1`    | **T55.3** — `catalog.price_history`, a declared report, 14 tests                          |
| `1d3d18b5`    | the three T55.3 guards                                                                    |
| `016658ec`    | **T55.4a** — rulebooks, the backfill, 20 tests                                            |
| `a98b807c`    | the migration statements asserted present before ordered                                  |
| `62fb37e4`    | the three T55.4a guards                                                                   |
| `52d08821`    | **T55.4b** — the redemption reads the version it was made under, 11 tests                 |
| `7e91f766`    | the freeze key's shape asserted in the migration too                                      |
| `36bc84dc`    | the two T55.4b guards, verified against broken code                                       |
| `f963dd8c`    | **T55.4c** — draft, preview, publish; six endpoints, bundle T30.140, 23 tests             |
| `6d43fc14`    | the four T55.4c guards, verified against broken code                                      |
| `8ee7f16c`    | **T55.4d** — many codes, one rulebook; D55.4d-1 on what a limit counts, 30 tests          |
| `b36b2c2a`    | the campaign-wide case that a never-taken count could not pass                            |
| `2ed28077`    | the four T55.4d guards, and the assertion the other seventeen could not make              |
| `11d42e08`    | **T55.4e** — the audience, frozen on publish; a migration, 22 tests                       |
| `ed8e05bf`    | the four T55.4e guards, including the DoD's own                                           |
| `21a6f4f7`    | **T55.5** — price-drop and back-in-stock alerts, a new group, 21 tests                    |
| `251946ae`    | the four T55.5 guards, and #671 reproduced on purpose                                     |
| `20565463`    | **T55.6** — trending as a materialised score, the public list's first sort, 27 tests      |
| `44b26a4b`    | **T55.7** — best sellers net of returned units; four T43.2a expectations changed, 9 tests |
| `3fd58526`    | **T55.8** — `sale_period`: one guard, three doors, a CHECK constraint, 20 tests           |
| `fccc4b0b`    | M55's unused bundle ids recorded — `T30.141`–`T30.144`, written last                      |
| `ba190a29`    | what the FULL suite caught: the page contract, the golden master, 17 unbounded inputs     |
| `e12defb9`    | the merge-time obligations, the gate, and the report closed                               |
| _this commit_ | the commits table completed                                                               |

Hashes are recorded one commit behind, because a hash written into the commit that carries it cannot
be right — and they are reconciled against `git log` rather than remembered, because two of them in
this table were wrong when they were written from memory.

## Decisions the owner has already taken (not re-opened)

- #556 is a **periodic aggregate**, not a change log, and its **capture half ships first**.
- #429's alerts are **`transactional: true`**, not marketing.
- #666 may go net of returned **units** and not net of per-product returned **value**.

## Decisions taken — all ten ruled, with their conditions

Full text in the breakdown. The rulings that added a **condition** are the ones to keep in view:

- **D-1** — both OHLC sets, entry × currency × day, fold-on-write **plus** the daily sampler.
  Conditions: the fold writes **in the same transaction as the price write** (the invariant M50
  established for the effect ledger, #285), and the daily upsert must be **safe under a real
  concurrent race** — an OHLC high that loses an update is silent forever. T55.1b AC12–13.
- **D-2** — rulebook + version rows with a pointer swap. **The decisive reason is #687, not
  ergonomics**: it makes the freeze a foreign key rather than a snapshot blob, and a snapshot can
  drift from what it claims to snapshot.
- **D-3** — audience authored as a `SavedView`, **frozen** onto the published version. Relayed to
  M57 directly (their T57.8 is saved-view export).
- **D-4** — take `isbot`, pinned. Both required checks run: **`isbot@5.2.2`, zero dependencies, zero
  peer dependencies, Unlicense, 48 KB, own types, published 2026-08-27.**
- **D-5** — `sort=trending` on the existing list. Condition: **declared through `list-query.ts`**,
  never a bespoke route parameter. T55.6 AC11.
- **D-6** — a new `watchlist` group, and the reason is consent rather than taxonomy. Condition:
  **a person with a watchlist item who has never opened preferences must receive the notification** —
  #671's exact shape. T55.5 AC13–14.
- **D-7** — the waitlist wins; deduplicated **at the recipient**, not per source.
- **D-8** — returns attributed to the lines this report counted, `netAsOf` disclosed.
- **D-9** — refuse the purchase, keep it published, return a **reason key** the client localizes.
- **D-0** — no epic; claim per issue. And the closing rule: **after the merge, diff the MR's refs
  against what actually closed and close the remainder by hand. Never count** — GitLab executed this
  round's `Closes` lists 9/12, 4/7, 4/11, 4/9 and 4/4.

## Registries and shared files this milestone will touch

See the ledger in the breakdown. Nothing has been written yet. The three worth flagging early:

- **`retention/policy.ts`** — M56 reads the whole registry; we append inside our own block.
- **`groups.ts`** — D-6 would add one member to a **closed vocabulary**. That is a rule that
  constrains other lanes and the coordinator is told the moment it is written, not at merge.
- **`test/integration/export-bundle.test.ts`** — **nothing**, and the absence is asserted: every new
  model is `holds: "none"`, so it must appear in neither `SECTION_OF` nor `DEFERRED_SECTIONS`.

## Pinned counts

| pin                                                               | from | to  | state                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------- | ---- | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| notification events (`registry.test.ts:141`)                      | 103  | 105 | not yet moved — **BASELINE-DEPENDENT, see the note below**                                                                                                                                                                                         |
| metered endpoints (`rate-limit-policy.test.ts:132`)               | 19   | 19  | expected unchanged                                                                                                                                                                                                                                 |
| notification groups                                               | —    | —   | **verified: no pinned count exists** (`groups.test.ts:82` asserts `toBeGreaterThan(0)`)                                                                                                                                                            |
| `entry_visits` column LIST (`content-visits.test.ts:130`, M44 S1) | 7    | 8   | **MOVED** — `isBot` added. Not a count but a pinned SET, and it fails closed the same way: any column added to `entry_visits` must be named there. The neighbouring `mozilla`/address assertions are what make it a leak test rather than a tally. |

> **The notification event count in this branch is right for this branch and wrong for `main`.**
> `registry.test.ts:141` is a hard `toHaveLength(103)`, not a floor. M55 T55.5 adds **two** events
> (103 → 105). M56 has already committed **one** — `ops.export_quota.exceeded`, T56.5, `48cfb8d1`
> (103 → 104). **The merged total is 106**, and whichever branch merges second goes red on a number
> the other lane moved, in a file neither would re-open.
>
> On rebase this number is **re-derived by executing the registry**, never by adding 1 to the
> literal found there — which is the discipline the comment block above that assertion exists for,
> and which already records three lanes that each wrote a number correct on their own baseline. That
> note is appended to, never edited, as M56 did.

## Guards verified by breaking them

Each one: committed first, `sha256sum` taken, the patch asserting it changed something, the test run
and **its output read**, then `git checkout --` on a clean tracked file, then `sha256sum -c`.

| guard                                     | the break                                                                   | what failed, and how it read                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the new export-map rule (T55.1a)          | `EntryPriceHistory: "prices"` added to `SECTION_OF` in `export-sections.ts` | **3 of 16 failed.** Mine named the model and said why: _"named in the export maps and are NOT classified `holds: "personal"`, so a person's own export would be built from a table that is not about them: EntryPriceHistory"_. The other two are the pre-existing declaration-vs-rendering pair, which is the shape M50 was caught by. |
| money is integer minor units (T55.1a AC2) | `listHighMinor Int` → `Float` in `schema.prisma`                            | **1 of 10 failed**, naming the column and its wrong type. The check is over the TYPE, not the name, because a `Float` called `listHighMinor` is exactly the mistake.                                                                                                                                                                    |
| the excluded dimensions (T55.1a AC3)      | `priceListId String?` added to the model                                    | **1 of 10 failed**: _"D-1 excluded the price-list dimension from v1"_. This is what keeps the exclusion a decision rather than an oversight somebody helpfully corrects.                                                                                                                                                                |

| the atomic fold (T55.1b AC13) | the upsert replaced by `SELECT` then `INSERT … DO NOTHING` / `UPDATE` | **3 of 16 failed**, including the staged race. It also exposed a MISLABELLED assertion of mine — see below; the test caught the break for a reason next to the one its message claimed. |
| the bar's low (T55.1b AC2) | `LEAST(...)` dropped from `list_low_minor`, taking EXCLUDED's value | **3 of 16 failed.** AC2 read as a value diff — `- "listLowMinor": 900 / + "listLowMinor": 1200` — and the race case failed with the corrected message _"the contender's observation was lost"_. |
| the write and its bar commit together (T55.1b AC12) | `observePrice` moved OUT of `prisma.$transaction`, awaited after it | **1 of 20 failed**, and only in the file written for it: _"the price survived a failed fold — they are not in one transaction: expected [ { …(11) } ] to deeply equal []"_. Every one of the 16 fold tests stayed green, which is the whole reason that file exists separately. |
| a derived bar never outranks a real one (T55.1c AC4) | `DO NOTHING` replaced by the merge, in `seedOpeningBar` | **2 of 10 failed.** AC4 read _"the backfill overwrote a real observation — a derived figure outranked a watched one"_ — but only after the assertion order was fixed; see below. |
| the opening bar is not backdated (T55.1c AC2) | `at` replaced by `${day}T00:00:00Z` in the backfill | **1 of 10 failed**: _"expected 2026-09-03T00:00:00.000Z to deeply equal 2026-09-03T09:00:00.000Z"_. |
| the keyset cursor (T55.1c AC5) | `p.id > ${after}` → `p.id >= ${after}` | **1 of 10 failed**, on `scanned: 9` against 5 priced rows — the last row of every page walked twice. |
| the dual pass itself (T55.2a AC3, AC4) | `classifyVisitor` rewritten as a pure deny-list: no user-agent is human, everything else is `isbot`'s answer | **3 of 31 failed** — AC3 (the novel string) and AC4 in both its unit and its integration form. **28 passed.** That number is the argument for the design, and it is recorded because it is the argument: a deny-list gets almost everything right, and is wrong exactly where nobody is looking. See below — it took two runs to get here. |
| unmeasured is not zero (T55.2b AC1) | the `CASE WHEN bool_or(is_bot IS NULL)` dropped, so the fold counts crawlers unconditionally | **6 of 9 failed**, led by _"an unmeasured day was reported as zero crawlers: expected +0 to be null"_. The filtering DATE went wrong too (`expected '2026-09-01' to be '2026-09-02'`), which is the confirmation that it is derived from the column rather than guessed alongside it. |
| both figures written absolutely (T55.2b AC6) | `bot_visits` incremented on conflict instead of replaced | **2 of 9 failed**: the re-fold case read `expected { …(8) } to match object { visits: 3, botVisits: 2 }` — 3 and 2, not 5 and 3. |
| the date names a boundary (T55.2b AC4) | the setting updated on every run instead of written once | **1 of 9 failed**: _"expected '2026-09-02' to be '2026-09-01'"_ — a date drifting forward erases the boundary it exists to name. |
| the rollup is not an average (T55.3 AC4) | first-open/last-close replaced by a running mean of the two | **2 of 14 failed**, both rollup cases. The three-day fixture is chosen so every averaged figure differs from every correct one — open 1100 vs 1000, close 1100 vs 800. |
| the organisation narrowing (T55.3 AC7) | `sqlForOrg(...)` replaced by `TRUE` in the price-history loader | **1 of 14 failed**: `expected [ 1200, 900 ] to deeply equal [ 1200 ]` — the narrow caller read another organisation's prices. Only one case covers it, correctly: it is the only one with two organisations. |
| every money column names its currency (T55.3 AC8) | `currencyKey` dropped from `listLowMinor` | **the module refused to load.** `defineReport` throws at boot: _"column listLowMinor is money and must name its currencyKey"_, so no test ran at all. Stronger than an assertion — but it checks PRESENCE, not that the key points at the row's own currency, which is what my case adds. |
| a coupon and its rulebook share an organisation (T55.4a AC5) | the organisation half dropped from `assertRulebookInOrganization` | **2 of 20 failed**, both as _"promise resolved … instead of rejecting"_ — a coupon was created against, and moved onto, another shop's promotion. |
| `rulebook_id` is NOT NULL (T55.4a AC4) | `ALTER COLUMN … SET NOT NULL` deleted from the migration | **1 of 20 failed.** First run said _"SET NOT NULL runs before the backfill"_ — wrong explanation, see below. After the fix: _"rulebook_id is never made NOT NULL — AC4 is not met"_. |
| the rules survive byte-identically (T55.4a AC1) | the copy filtered out `min_subtotal`, so the rules survive NEARLY intact | **1 of 20 failed**, naming the coupon: _"RICH-…: the migrated rules are not the coupon's rules"_. **Every row COUNT was still correct** — one rulebook, one version — which is precisely why AC1 is written as byte-identity. A €50-minimum code had become a code with no minimum. |
| the freeze itself (T55.4b AC2, AC8) | `resolveRules` made to ignore the recorded version and read the live one | **2 of 11 failed**, each naming the figure: _"the discount moved under a publish made after the code was applied: expected 1000 to be 5000"_ and _"a vanished version silently fell back to live rules: expected 5000 to be +0"_. |
| the order's key refuses rather than cascades (T55.4b AC6) | `ON DELETE RESTRICT` → `CASCADE` in the migration | **1 of 11 failed**: _"an order's frozen version could be deleted"_. |
| the publish is one transaction (T55.4c AC2) | `prisma.$transaction` in `publishRulebookVersion` replaced by an immediately-invoked function taking `prisma` | **1 of 14 failed**: _"a version row survived a publish whose pointer swap failed — the two are not one transaction: expected [ { …(9) } ] to deeply equal []"_. The forced failure is real rather than mocked — the pointer swap is organisation-narrowed, so publishing a stranger's rulebook fails on the second write with the first already issued. |
| the loser is refused, not retried (T55.4c AC3) | a retry-on-`P2002` loop added around the publish, which is what “just make it work” looks like | **1 of 14 failed**: _"promise resolved '{ rulebook: { …(6) }, …(1) }' instead of rejecting"_. The retry publishes as version 2 a draft its operator never read, which is exactly the outcome the design refuses. |
| the version key is UNIQUE (T55.4c AC4) | `CREATE UNIQUE INDEX` → `CREATE INDEX` on `(rulebook_id, version)` in the migration | **1 of 14 failed**, on the file's own text. Every existing database would still be correct and every NEW one silently able to hold two version 1s — which is why the file is asserted and not only the behaviour. |
| publishing is its own permission (T55.4c AC7) | the publish route's `onRequest` changed from `can_publish` to `can_edit` | **1 of 9 failed**: _"a drafter could make a promotion live: expected 201 to be 403"_. |
| the campaign-wide count is TAKEN (T55.4d AC4) | `usesRulebookScope(rules)` in `buildContext` forced to `false`, so the counts are never taken | **1 of 18 failed**: _"a campaign-wide count was never taken: expected +0 to be 5000"_. **Seventeen passed** — see below; that number is the finding, not the pass. |
| an untaken count is not zero (T55.4d AC4) | `?? 0` added where the gate reads the campaign-wide counts | **1 of 18 failed.** The fail-closed half: a five-hundred cap compared against a count nobody took would let every code keep working, and nothing else in the file can see it. |
| a batch happens or it does not (T55.4d AC3) | `prisma.$transaction` in `createCouponsOnRulebook` replaced by an immediately-invoked function taking `prisma` | **2 of 30 failed**, in the service file and through HTTP: _"expected { organizationId: 'org_root', …(9) } to be null"_ — the code before the collision had survived. |
| a repeat INSIDE the batch is caught first (T55.4d AC3) | the pre-write duplicate scan removed | **1 of 18 failed**: the refusal came back as `coupon.bulk_code_exists` instead of `coupon.bulk_code_duplicated`, which would send an operator looking for a code somebody else owns. |
| the identity predicate survives (T55.4e AC4) | `{ id: userId }` deleted from `audienceWhere`'s `AND` | **3 of 22 failed**, and in the right order: the PREMISE first — _"the identity predicate is not in the executed query: expected [ {}, { deletedAt: null, …(1) } ] to deep equally contain { id: 'user-42' }"_ — then the behaviour, _"expected 5000 to be +0"_, an outsider handed €50 by an audience that now matched everybody. |
| an unresolved audience refuses (T55.4e) | `ctx.inAudience === true` → `!== false` in the gate | **1 of 22 failed.** Only the preview case can see it: every other audience assertion is a refusal, and `null` refuses too. The same shape as T55.4d's campaign counts, one task later. |
| an audience names a segment, not a person (T55.4e AC9) | `ids`, `notIds` and `q` added to `AUDIENCE_FIELDS` | **4 of 22 failed** — the three individual-naming dimensions each published where they should have been refused, plus the vocabulary assertion. |
| authoring is the operator's own view (T55.4e AC7) | the `ownerId !== actorId` half dropped | **1 of 22 failed**: another operator's saved view was accepted as a promotion's audience. |
| the flag agrees with the group (T55.5 AC1, AC2) | `catalog.favourite_price_drop` flipped to `transactional: false` | **4 failed across two files.** `groups.test.ts` named the disagreement, and the load-bearing one is _"a watchlist alert was gated on marketing consent: expected 0 to be greater than 0"_ — **#671 reproduced exactly**, a feature that ships looking correct and reaches nobody. |
| the group is not marketing (T55.5 AC14) | `watchlist.marketing` flipped to `true` | **4 failed**, led by the preference surface: the group went OFF by default, so every existing account — none of which has a stored row — would never have received one. **AC13 still passed**, and that is worth stating: `transactional: true` short-circuits the consent check, so the marketing flag alone changes the DEFAULT and not the send. The two ACs are testing two different mechanisms, which is why both exist. |
| close-to-close, not the intraday low (T55.5 AC4) | the drop query changed to compare today's `effective_low_minor` against the previous close | **1 of 13 failed**: _"an intraday dip was reported as a price drop"_. The bar records the dip on purpose; alerting on it would tell a hundred people about a price nobody could buy at. |
| the waitlist wins (T55.5 AC6, D-7) | the recipient-level exclusion removed from the restock fan-out | **1 of 13 failed**: _"expected 2 to be 1"_ — one person, two lists, two messages. |

Restores verified by checksum in all thirty-eight cases; green afterwards in every case.

**Not sabotaged, and stated rather than implied.** Two of them. The entry cascade (T55.1a AC10). Breaking it needs a
migration, not a schema edit, so it is demonstrated positively instead — the deleted entry's bar is
gone **and the neighbour's bar is still there with its own figure**, which is what separates a
cascade from "the table is empty".

And the LIVE `Restrict` key behind T55.4b AC6: breaking it means re-deriving every worker database
from the template, so the constraint is asserted from two independent directions instead — the
database refuses the delete with `P2003`, and the migration file is asserted to say
`ON DELETE RESTRICT` and not `CASCADE`. The second half IS sabotaged, and the first is demonstrated
positively.

### The break that failed on the wrong assertion

The read-then-write sabotage failed the race test — but on `listLowMinor`, **not** on the
`listHighMinor` assertion I had labelled _"the higher observation was lost"_, which **passed against
the broken code**. Under read-then-write the writer that lost was the _contender_: its `SELECT` saw
no row, because the holder's insert was uncommitted, so it took the insert branch, blocked on the
unique index, and ended as `DO NOTHING`. Its 1200 vanished while the high stayed 1500 — so the high
was right and the low was wrong, the exact opposite of what my message said.

Two things changed in `307d3725`. `samples` is now asserted **first**, because it is the one figure
neither writer can satisfy alone. And each high/low assertion now names _which_ writer it belongs
to. The corrected label paid for itself on the very next sabotage, which read
_"the contender's observation was lost: expected 1500 to be 1200"_ and needed no thinking about.

This is the lane contract's fifth shape from the other side: a break that fails the test **for a
different reason than the message claims** is as misleading as one that does not fail at all, and it
is only visible if the output is read rather than the exit code.

### And one where only ONE of three counts could have caught it

The paging sabotage repeats the last row of every page. `written` was still 5 and `skipped` was 4 —
both defensible-looking numbers — because `DO NOTHING` absorbs a repeated row silently. Only
`scanned` moved, to 9. **The property that makes the backfill safe to re-run is the same property
that hides a paging bug from every count except the one that counts inputs.** So AC5's assertion is
over `scanned` first, and that is not incidental.

### The sabotage that was supposed to fail two cases and failed one

The deny-list break was written into T55.2a's Definition of Done, with the expected result stated in
advance: AC3 and AC4 go red. On the first run **only AC4 did**.

AC3's novel agent ended `+https://example.invalid/never-published`. `isbot` matches on `http`, so
the deny-list caught it by accident — and the single assertion that distinguishes a dual pass from a
deny-list **passed against a deny-list**. It would have shipped reading exactly like proof.

The case now asserts `isbot(novel) === false` before anything else, so it fails and says to choose
another string if the list ever learns this one, rather than quietly becoming a tautology. Re-run
after that (`a5470880`): 3 failed, 28 passed, exactly as the DoD predicted.

**Only three of the thirty-one assertions in these two files actually carry the design.** The other
twenty-eight are satisfied by either pass alone. That is not a complaint about the tests — a browser
still has to be classified a browser — but it is the honest measure of where the value is, and it is
why the DoD asked for the number rather than for a pass.

### `-1` compares as earlier than everything

The AC4 sabotage deleted `SET NOT NULL` outright, and the test failed saying it _ran too early_.
Both `indexOf` results are `-1` when a statement is missing, and `-1` is less than every real
offset — so an ordering assertion on its own reports an **absent** statement as a **misordered** one.
Presence is now asserted first, for all three statements, and the re-run reads
_"rulebook_id is never made NOT NULL — AC4 is not met"_.

Third instance in this milestone of one shape: the right test failing for the wrong reason. The
first was T55.1b's race label, the second T55.2a's AC3, this is the third. All three were only
visible because the break's expected result was written down first.

## T55.1b — what the fold is, and what it is not yet

**The merge is one `INSERT … ON CONFLICT DO UPDATE` and exists in exactly one place.** It was
tempting to write a pure TypeScript fold beside it and test that; two implementations of one rule is
the "second answer to one question" this project refuses, and the SQL is also what makes the fold
safe under a race. So the pure half of this feature is the **observation** — which civil day, and
what a campaign makes the price — and that is what `test/unit/price-history-observation.test.ts`
covers. The arithmetic is specified against Postgres.

**Two writers.** A price write folds **inside the writer's own transaction** (AC12), and a
six-hourly sample folds what no write causes. The sampler is six-hourly rather than daily because a
campaign running nine-to-five is invisible to a midnight sample — and catching exactly that is the
only reason the second writer exists.

**No new queue and no seventh clock.** `price-sample` is a job name on the existing reminder queue,
with its **own** repeatable cadence, because a repeatable job carries one per name — M50's point
about the close sweep. One entry added to `test/helpers/queue-mocks.ts` (`schedulePriceSampling`);
no new queue, so not two.

### Two write paths are deliberately NOT folded, and this is not an omission

| path                                    | why not                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the M42 **import** (`prices.import.ts`) | folding needs the report time zone per row, and the only clean place to put it is `ImportRunContext` — **a type M57 owns this round.** The registry protocol says report a cross-milestone dependency rather than build against it. Reading the setting per row instead would be thousands of settings reads on a bulk import. **The sampler covers imported prices within six hours**, at the day granularity the series has anyway; what is lost is the intraday extreme of an import. |
| the entry **copy** (`copyEntryPrices`)  | it is a repository function taking a transaction, and folding there would put campaign resolution in the persistence layer. A duplicate is a new product; its series starting at the next sample is correct, and `model-copy.ts` already refuses to give it the original's chart.                                                                                                                                                                                                        |

Both are **stated rather than silently skipped**, and AC "every path that writes an `EntryPrice`
folds" is therefore **partially met**: the admin write path folds; the import and copy paths are
covered by the sampler at day granularity.

## T55.1c — the opening bar, and the two decisions the task was asked to record

**A script, not a data migration** (the AC left this open deliberately). Every migration in
`prisma/migrations` is DDL; a row-writing one would be the only exception and would be wrong three
ways. It runs on a **fresh** database too, so it would seed a price history for whatever the seed
script planted — a fabricated series in the one place nobody would look for it. It runs **once, at
deploy**, so a shop whose catalogue is imported the next morning gets nothing and there is no
supported way to make a migration run again. And it cannot be **dry-run**, which the M40 invoice
backfill established as the bar for anything writing durable records.

So it follows M40 T40.2d exactly: `price-history-backfill.service.ts` holds the decision,
`scripts/backfill-price-history.ts` holds the arguments, `npm run prices:backfill` runs it, and
`--dry-run` reports without writing. The risk the breakdown named — a script is easier to forget —
is what AC1 makes survivable: a second run writes nothing, and the 6-hourly sampler closes the gap
from its next tick regardless.

**A derived bar carries no flag, and that is the second decision.** The obvious `derived boolean`
would be a lie within hours: the row is an OHLC bar that the day's real writes fold _into_, so a bar
seeded at 09:00 and observed at 09:05 would still read `derived` while holding a genuine close. What
actually says "nobody watched this" is `samples = 1` with `first_observed_at = last_observed_at` —
which stops being true at exactly the moment it stops being true.

`first_observed_at` is the instant the backfill ran, never backdated (AC2). A bar claiming to have
watched a price on a day this code did not exist is indistinguishable from a real one afterwards.

### Two shared-file changes T55.1c made, both in the price-history files it owns

- `loadPublicAuthoredPrices(at)` became `loadPublicAuthoredPrices(at, page)` — keyset-paged on
  `entry_prices.id`, with `eachPublicPrice()` as the async generator over it. AC5 asked the backfill
  to be bounded; leaving the **sampler** unbounded two lines away would have meant one of the two
  catalogue-wide passes forgetting the bound. Both walk the generator now, and the sampler's 16
  tests are unchanged and green.
- `seedOpeningBar()` sits beside `foldPriceObservation()` as the same INSERT with the opposite
  conflict behaviour — `DO NOTHING` rather than the merge. It returns the row count, which is what
  makes "written" and "skipped" countable rather than inferred.

## T55.2a — the dual pass, and the dependency it rests on

**`isbot@5.2.2`, pinned exactly** (no caret). The leaf check was re-run at this commit rather than
trusted from the breakdown: **zero dependencies, zero peer dependencies, Unlicense, own `index.d.ts`,
72 KB on disk, last published 2026-08-27.**

**isbot alone would not have been enough, and the probe says so.** Run against the AC2 table it
answers correctly for all five named crawlers and all five browsers — and answers **`false` for a
novel string and for the empty one**. That is the deny-list's default, and it is the whole reason
pass 1 exists: a deny-list's answer for every scraper written after its last update is _human_.

So the classifier is two passes in the IAB/ABC order. **Pass 1** asks whether the agent looks like a
browser at all: the `Mozilla/[45].0` lineage **and** a family token carrying a version — `Chrome/`,
`CriOS/`, `Firefox/`, `FxiOS/`, `Gecko/`, `Version/… Safari/`, `OPR/`, `Edg*/`, `SamsungBrowser/`,
`Trident/`, `MSIE`. Anything matching neither half is a bot. **Pass 2** is `isbot`, and it is not
redundant: the evergreen Googlebot agent carries `Chrome/128` and `Safari/537.36` and sails through
pass 1. The test asserts that it does, so the reason pass 2 exists is written down as an assertion
rather than a comment.

**What this cannot do, stated rather than implied.** A crawler that copies a real browser's agent
exactly is invisible here — a user-agent is a self-declaration. The figure is "reads that did not
announce themselves as a program", not "reads by humans". Reverse DNS on the address is IDEA-55.4
and is not claimed.

### The user-agent reaches the verdict and nothing else (AC5)

Asserted over the **raw** row rather than the typed one, so a column added later that happened to
hold the agent could not slip past; and over the captured `logger.warn` on `enqueueVisit`'s failure
path, which is the only place in this flow that logs anything about a signal.

One thing worth a reviewer's eye rather than a claim: AC6 puts the classification **in the worker**,
so the agent does travel in the BullMQ job payload — alongside the raw address, which has travelled
there since M44 — and is deleted with the job on completion. It reaches no column, no log line and
no error payload. The alternative, classifying on the request, would keep the string inside the
request but is what AC6 rules out.

### `userAgent` is a REQUIRED field on `VisitSignal`, deliberately

`npm run typecheck` named all eight existing call sites the moment the field appeared. An optional
field would have let a new read path silently produce bot-classified rows, since a missing agent is
a bot by AC4 — the failure would have been an undercount nobody could see.

### `is_bot` is nullable with no default, and that is T55.2b's foundation

A `@default(false)` would assert that every read recorded before this shipped was human — the one
claim this table cannot support, because the agent was never stored and cannot be recovered. `null`
means _not measured_.

## T55.2b — the discontinuity, handled in three refusals

**`visits` did not move.** It still counts every recorded read, crawlers included, so a series
spanning the change is continuous in what it counts. The new fact arrived in a new column. AC3 is
asserted by folding a day of unclassified rows, re-folding it, and comparing — including the row id,
because a replaced row would be a different row wearing the same number.

**`bot_visits` is `null` for a day nobody measured, and `0` only for a day somebody did.** The fold
computes it as `CASE WHEN bool_or(is_bot IS NULL) THEN NULL ELSE COUNT(*) FILTER (WHERE is_bot) END`
— so a day straddling the deploy, where one row carries no verdict, is unmeasured rather than
partially counted. A partial count would be a real number, smaller than the truth, with nothing
marking it. The load-bearing test is the PAIR: a measured day with no crawlers reports `0` and an
unmeasured day reports `null`, in the same run.

**The date travels with the figure.** `engagement.botFilteringSince` rides beside `views` on every
public entry payload — not in a separate call, because a chart that bends needs its explanation
attached rather than available. It is a setting written **once**, by the same fold that writes the
column, from the first day the DATA supports rather than the day the code shipped: an instance whose
worker was down for a week began measuring when it came back. A test asserts a later fold does not
move it, because a value that drifted forward would erase the boundary it exists to name.

`Entry.viewCount`'s meaning is unchanged and now says so in the schema (AC5): a cached total whose
basis silently changed is the discontinuity with no flag on it.

### Shared files T55.2b touched

- **`test/contract/__snapshots__/page-payload.contract.test.ts.snap` (M46's golden master)** — four
  snapshots, **purely additive**: `+ "botFilteringSince": null` and nothing removed. Verified by
  reading the diff rather than by the update exiting 0.
- `src/models/content/content-public.schemas.ts` — one property on `engagementObject`.
- `zeroEngagement()` in `content-read.service.ts` returns `null` for it, not the real date: that
  block says "no figures were resolved here", and a date attached to zeroes would qualify a
  measurement nobody took.

### One query added to the public entry read

`resolveEngagement` gained a settings lookup, in the existing `Promise.all` — one per page, not one
per row. `content-read-budget.test.ts` is green. The alternative, deriving the date from
`MIN(day) WHERE bot_visits IS NOT NULL`, would walk the entire unclassified prefix of the table on
every read, which is the wrong shape for a value that changes once in a deployment's life.

## T55.3 — `catalog.price_history`, and the AC that could not be met as written

A declared report and nothing else — no route, no controller, no response schema, no cache strategy.
It is exercised through the engine for that reason: a direct call to `run` would test the arithmetic
while proving none of the things the declaration is for.

**AC9 asks for an invalidation hook that would be wrong to build.** Its two halves are "a new bar
retires the open-period cache for that entry" and "does not retire a closed period". The cache epoch
is per `(organisation, dataset)` — deliberately coarse, per `report-cache.ts` — so a bump retires
**every** cached answer for the dataset, closed periods included. Building the hook would satisfy the
first half by violating the second, and would throw away a year-wide aggregate every time somebody
edited a price.

So `prices` joins `notifications` as a dataset with **no hook, by the same argument**: every writer
of a bar takes `at` and defaults it to now, so a past window cannot acquire a bar it did not already
have, and there is no backdated write to enumerate. Today's series is kept fresh by
`openPeriodTtlSeconds` of five minutes instead. The obligation is written into `REPORT_DATASETS`
beside the argument: **if anything ever folds an observation into a past day — a late-arriving
import, a corrected bar — that path must bring a hook with it and that paragraph stops being true.**

**AC9 is therefore reported as met in substance and NOT as written**, which is the honest state: the
closed-period half is met by construction, the open-period half by TTL rather than by the hook the AC
assumes. Flagged rather than reinterpreted.

### The rest, briefly

- **Permission is `inventory.report`**, not a new resource. Both existing catalogue reports use it,
  and minting one no capability expands to would be a gate nobody can pass — indistinguishable from
  one that works until somebody needs it.
- **Bounded on SERIES, not on rows.** Two queries: the first picks the `(entry, currency)` pairs by
  how much was observed, the second loads only their bars. Ninety days over ten thousand entries in
  two currencies is nearly two million bars, and half a series is a chart with an unexplained cliff.
- **The rollup takes the first open and the last close**, decided by comparing DAYS rather than by
  trusting the loader's `ORDER BY` — a rollup that depended on arrival order would break silently
  the first time a second sort column appeared, and there is a test for exactly that.
- **The period is cut by the shared `periodKey`**, so a month here and a month in the sales report
  cannot come to mean different things. Same rule as `newBarRow`, one layer up.
- **AC7's premise is asserted first**: `orgScopeFor(["inventory.report:all_orgs"], …) === "all_orgs"`
  before anything is concluded from what the narrow caller could not see. `parseGrant` takes
  `lastIndexOf(":")`, so a grant with two suffixes matches nothing and the narrowing case would pass
  while proving only that a malformed string reaches no rows.

### Registry touched

`REPORT_DATASETS` — `["orders", "inventory", "notifications"]` → `+ "prices"`. No pinned count over
it; `define.ts` checks membership, and `catalog.reports.ts` gains one definition and one array entry.

## T55.4a — rulebooks, and the four things the ACs did not anticipate

The migration is the risk, not the feature, and it is written in the only order that works: create
the tables, add `coupons.rulebook_id` **nullable**, backfill, `SET NOT NULL`, then the foreign key.
Prisma's generated form added the column `NOT NULL` outright, which fails on any database that has a
coupon. Ids are derived — `md5(coupon.id || ':rulebook')` — so an interrupted migration replays.
`coupons.rules` is **not** dropped (AC3): a rollback loses no promotion.

The backfill is tested by reading its own statements out of the migration file and re-executing them
against real Postgres with real coupons, which works precisely because the ids are derived. AC1 is
asserted as `JSON.stringify(version.rules) === JSON.stringify(coupon.rules)` — a count would report a
nearly-intact rules array as a success, and a nearly-intact rules array is a discount that changed
silently.

### Four things the ACs assumed and the code disproved

1. **AC7 said both models are `holds: "none"`. The schema-derived guard refused it** —
   `publishedByUserId` names a person. Classified `holds: "personal"`, `export: "none"`,
   `erase: "detach"` on the `StockMovement`/`ReportSchedule` precedent: an operator's act, not a fact
   about a customer, and `SetNull` leaves the version saying the rules were published without the
   name. The AC told the task to check rather than assume; this is what checking found.
2. **A new permission needed a grant migration, and `system-roles.test.ts` said so before any code
   ran.** `coupons.publish` in the catalog plus `coupon_publish:manage` in `capabilities.ts` left the
   permission unheld by any role — the "gate nobody can pass" the skill warns about. Added
   `20260903202100_grant_coupon_publish_capability` in the JOIN-guarded form.
   AC9 is tested as **expansion**, not membership: `expandAlias("coupon_publish:manage")` produces a
   grant that `grantCovers` matches to `coupons.publish.create`, and `expandAlias("coupons:manage")`
   produces none that does.
3. **`Coupon.rulebookId` being NOT NULL broke 19 fixture call sites** across 7 files, all creating
   coupons straight through Prisma. Fixed with `test/helpers/coupons.ts` (`makeCoupon`,
   `makeCoupons`, `upsertCoupon`) rather than by threading an id through each — those fixtures were
   building a coupon the application can no longer produce, and the helper mirrors `createCoupon`.
4. **Two of my reads did not go through `whereForOrg`**, and `organization-scope-reads.test.ts` named
   both. A third — `findPublishedVersion` — was a bare `findUnique` by id on an organisation-scoped
   model that **no guard caught**; it is now `findFirst` with the scope predicate. Its safety was
   inherited from callers, and nothing carried that provenance.

### What the FULL suite caught that the targeted runs did not

- **`i18n-batch-d.test.ts`** — two `AppError` subclasses constructed with string literals. Both moved
  to `coupon.rulebook_not_found` / `coupon.rulebook_version_immutable` in `en` **and** `fa`, and the
  immutability test now asserts `messageKey` + `messageParams: { version }` rather than a sentence —
  which is the stronger assertion anyway: the refusal has to NAME the version.
- **Two frozen payload fixtures** (`one-of-one-golden-master.json`, `page-payload-pre-m46.json`),
  from T55.2b's `botFilteringSince`. Both carry a deliberately awkward regeneration flag for exactly
  this case. Regenerated, and **the diff read line by line before accepting it**: 7 lines, every one
  an addition of `"botFilteringSince": null`, nothing removed and nothing changed.

### Registries touched

`personal-data.ts` · `scoped-tables.ts` · `retention/policy.ts` · `authz/catalog.ts` ·
`authz/capabilities.ts` · `authz/legacy-aliases.ts` · `i18n en+fa coupon.ts` ·
**three row factories in `organization-leakage-matrix.test.ts`** (`Coupon` needed rewriting too — it
now creates a rulebook first).

## T55.4b — #687, and the invariant this ESTABLISHES

M29's rules snapshot froze the money and #10's capstone asserts it. It never froze the coupon rules:
`OrderCoupon` held only `couponId`, the snapshot only `couponCodes: string[]`. **Editing a live
coupon silently rewrote the reasoning behind every order it had ever discounted.** This task creates
the invariant rather than preserving one, which is why it is the half of #555 that should survive if
the milestone is ever cut back.

Every load-bearing assertion is about **money**. A test asserting "the version id was recorded"
passes against an implementation that records it and ignores it — so the cases publish a materially
different version (50% off versus 10% off on €100) and assert the discount did not move. Its premise
is asserted too: a code applied _after_ the publish gets €10, so "it did not move" is not also true
of an implementation that ignores rulebooks entirely.

### Three answers, and the third is stated rather than defaulted

`frozen` — a version was recorded and found. `fallback` — nothing was recorded, so the rulebook's
current published version is used **and the result says so** (AC5); the label is about provenance,
not about whether the figure differs, so it is still `fallback` when the fallback agrees.
`unfrozen` — a version was recorded and is gone.

**The `unfrozen` case is where the test found a defect in my own implementation.** It first resolved
to an empty rules array, which `evaluateCoupon` treats as _eligible for zero_ — so a code whose
version had vanished applied for nothing and left the customer a line worth €0 with no explanation.
It now drops with `coupon.no_longer_available`, which is what AC8 actually asks for: the same answer
the loop already gives a code it cannot find.

### AC6, made stronger than it asks

AC6 asks that `OrderCoupon.rulebookVersionId` never be a **cascading** key that could take an order's
line with it. It is `Restrict` — which takes nothing, it **refuses the delete**. `retention/policy.ts`
already files versions as `retained` because they are what makes an old order explainable, and a
convention nothing enforces holds until somebody writes a cleanup script. Two tests: the delete is
refused with `P2003`, and the order's line is still there afterwards with its pointer intact.

The cart's copy of the same column is `SetNull`, deliberately: a cart is transient and a code whose
version has gone is a code that stopped applying. An order has been settled and has nothing to fall
back to.

### AC7 is reported HALF met, and the half that is not is vacuous

`coupon-release.service.ts` reads no coupon rules at all — it reverses money already recorded, from
`discountCents - manualDiscountCents`. There is nothing there for a frozen version to change, so
"the release reads the frozen version" cannot be made true by writing code; it can only be made true
by inventing a dependency. Reported as inapplicable rather than ticked.

### The snapshot version is NOT bumped, and the reason is in the field's comment

`ORDER_RULES_SNAPSHOT_VERSION`'s contract is that an unknown version falls back to stored totals — so
bumping it would make every EXISTING order fall back rather than read fine. A v1 reader ignores a
field it does not know, which is exactly why adding one is safe.

## T55.4c — three verbs, and the race that must have a loser

Six endpoints under `/admin/coupon-rulebooks`: list, create, read, edit-the-draft, publish, preview.

**The draft is deliberately not validated.** A draft is a document somebody is halfway through
writing, and refusing to save one that names a rule type which does not exist yet would make the
feature useless for the case it exists for. Validation is at publish, where an invalid rule stops
being a note to self and becomes what a customer's discount is computed from. The preview EVALUATES
an invalid draft rather than refusing it — `coupon.unknown_rule` coming back is how an operator
finds out what publish will refuse, before pressing publish.

**Publishing does not take a lock, and that is the design rather than an omission.** Locking the
rulebook would make the second operator wait and then succeed — publishing, as their own decision,
a draft they never read. The unique index on `(rulebookId, version)` arbitrates instead: both
compute the same next number, one commits, and the loser is refused **naming the version that won**,
read back from the table rather than assumed to be "mine minus one", because an operator told
"somebody beat you" with no version to look at cannot act on it.

**AC2's forced failure is real, not a mock.** The pointer swap is organisation-narrowed, so
publishing a stranger's rulebook issues the version insert and then fails on the swap. One test
therefore proves both that the two writes are one transaction and that a cross-organisation publish
leaves nothing behind.

**AC6's instrument is the whole database, not the coupon tables.** `snapshotDatabase()` +
`snapshotDiff()` from M42, which fingerprints `count(*)` **and** `sum(xmin)` on every table: a row
count has been defeated twice in this project by an upsert against a row that already existed, and
the failure mode here is a write somewhere nobody thought to look. The preview cannot write anyway,
by construction — it calls the pure engine over a context assembled entirely from the request, so
there is nothing to look up and therefore nothing to record.

### AC7 names a permission that does not exist

The AC says "a caller holding `coupons.update`". There is no such permission: the catalog's coupon
actions are `list`/`create`/`view`/`edit`/`destroy`, and the drafting right is **`coupons.edit`**.
Reported as met **in substance under the real name** rather than silently renamed — the property the
AC asks for is that drafting and publishing are separable, and that is what the test asserts, with
`coupons:manage` on one side and `coupon_publish:manage` on the other.

The publish capability is proved **holdable**, not merely catalogued: the test builds an operator
who holds it and passes the gate. A permission no capability expands to is a gate nobody can pass,
and it is indistinguishable from one that works until somebody needs to pass it.

### Registries and shared files T55.4c touched

- **`scripts/endpoint-inventory/bundle-map.ts`** — `T30.140` appended as **phase 3**, eight extra
  ACs. This lane's block is `T30.140`–`T30.144`; 137–139 are already permanent skips, so 140 is the
  next contiguous id and no reservation was needed. `RESERVED_BY_ANOTHER_LANE` untouched.
- **`src/services/audit/audit.service.ts`** — `CouponRulebookPublish` and the `CouponRulebook`
  target type. No pinned count covers either.
- **`src/routes/admin/index.ts`** — one import, one registration, feature-gated on `coupons`.
- **`src/i18n/messages/{en,fa}/coupon.ts`** — `coupon.rulebook_draft_invalid` and
  `coupon.rulebook_version_taken`, both catalogues, placeholders asserted to match.
- **`test/endpoint/_meta/list-pagination-contract.test.ts`** — `rulebookPreviewResponseSchema` added
  to `EXEMPT` with its reason, on the `remarkWriteResponseSchema` precedent: the array is
  `giftProductIds`, the outcome of one evaluation rather than a collection.

Regenerated: `gen:inventory` and `gen:bundles`, committed with the change. **646 endpoints** (was
640).

### Deliberately not built

- **No endpoint that lists or reads a past VERSION.** T55.4b records the version id on every
  redemption and nothing yet reads it back through the API. The gap is real and it belongs with the
  surface that explains an order, not here; flagged rather than quietly added.
- **`GET /admin/coupons` still reports the retained `coupons.rules` column**, which is a fallback
  read by nothing on the redemption path. The coupon↔rulebook surface is T55.4d's, and changing that
  DTO here would change a shipped response shape in the task that does not own it.

## T55.4d — D55.4d-1, and seventeen assertions that could not tell

### The decision AC4 demands, in one line

**A `USAGE_LIMIT` counts PER CODE unless its config says `scope: "rulebook"`.**

The default is compatibility, not preference. Every coupon authored before
rulebooks existed carries a `USAGE_LIMIT` with no scope, and reading those as
campaign-wide would change what every shipped promotion means — silently, and in
the direction that gives customers fewer redemptions than the operator sold
them. `"rulebook"` is what a rulebook is FOR: fifty influencer codes under one
cap of five hundred is a different product from fifty codes with ten each, and
before this there was no way to say the first. Putting the choice in the
promotion's own config rather than in a setting means no existing campaign
changes meaning when somebody flips a switch.

**No counter moved, so this is not a data migration.** The breakdown's risk note
says that if AC4 chose campaign-wide, `timesUsed` would have to move. It did not
have to, because the campaign-wide total is DERIVED — paid orders across the
rulebook's codes, read from `orders.coupon_code`, which is **the same column the
per-code count reads**. That is the point: an operator compares the campaign
total against the sum of its codes, and counting them from two places would make
them disagree for reasons nobody could find.

**The two extra queries are taken only when a rule asks**, and the predicate
that decides is `usesRulebookScope()` — exported, and used by the gate's own
module. Written twice, once as a condition in the caller and once as a reading
of the config in the gate, they would be two answers to one question.

**A count that was never taken is `null`, never zero.** A campaign-wide cap
compared against `null` REFUSES. Treating it as zero is how a promotion with a
five-hundred limit becomes unlimited — invisibly, because every code simply
keeps working.

### The assertion the other seventeen could not make

Every rulebook-scope case in the file was a REFUSAL: a cap of one, a redemption,
a sibling refused. And `null` — the value the context carries when the counts
were never taken — **also refuses**. So all of them would have passed against an
implementation that never counted anything at all.

The case that discriminates is the positive one: a cap of **two**, one
redemption, sibling still worth €50. It was added before the sabotage, and the
sabotage then failed exactly it and nothing else — **1 of 18, with 17 passing**.
That is the same shape as T55.2a's deny-list, and it is the second time this
lane has found it: _a suite full of refusals cannot tell a working check from a
missing one, because the safe answer and the broken answer are the same answer._

### The rest

- **AC1/AC2** are asserted as money across three codes, and the frozen-version
  case rides through this path too: the basket that applied a code before a
  correction keeps the terms it was shown, while a code applied after gets the
  new ones.
- **AC3** — `POST /admin/coupon-rulebooks/{id}/coupons`, one transaction, all or
  none, capped at 200 codes. Written one at a time rather than with
  `createMany`, deliberately: `createMany`'s unique violation names the
  constraint and not the row, which would leave the refusal unable to say WHICH
  of fifty codes was taken — the only fact the operator needs. A duplicate
  INSIDE the batch is caught before anything is written, so the operator is not
  sent looking for a code somebody else owns.
- **AC5** — a rulebook survives a deleted code, and its siblings still redeem.
  The other direction is a database guarantee: deleting a rulebook codes still
  point at raises `P2003`, because `Coupon.rulebookId` is `onDelete: Restrict`.
- Seven endpoints on bundle `T30.140` now; still under the ten-endpoint cap.
  **647 endpoints** (was 646). `mintCodesResponseSchema` joins
  `rulebookPreviewResponseSchema` in the pagination contract's `EXEMPT`, with
  its reason: it is the receipt for one batch, not a page of anything.

## T55.4e — the audience, and AC9 answered by refusing rather than reclassifying

The audience is authored by pointing a rulebook's **draft** at one of the
operator's own `SavedView`s, and **publishing copies the resolved query onto the
version**. Nothing reads the view again. That is M42's `resolveExportFilters`
rule one domain over, and the reason is the same twice: recording "saved view 7"
stops explaining anything the moment somebody edits view 7 — and
`SavedView.owner` is `onDelete: Cascade`, so a promotion holding a live
reference stops working when its author leaves. Both are asserted: the view is
deleted, the owner is deleted, and the coupon still pays €50.

### AC4 is the specification, and it is asserted over the query

`audienceWhere()` conjoins the audience, the list's own `role`/`status`
predicate and `{ id: userId }` **under `AND`**. The obvious form spreads all
three into one object, which is exactly what #560 had to fix one level down:
two spreads writing one key is not a conjunction, the later wins silently, and
which one that is depends on the order of two lines.

Losing the `id` produces **an audience that matches everybody** — a coupon that
works perfectly for every customer who tries it. So the premise is asserted over
the built predicate, pure and exported, before any behaviour. The sabotage
failed the premise first and the behaviour second, which is the order the DoD
asks for.

### AC9's answer: a published audience may not name a person

`ids`, `notIds` and a `q` that is somebody's email address can each name one
customer. A frozen audience naming an individual would make **every published
version a record about that customer** — appearing in their export, erased with
them, reclassified under `personal-data.ts`. That is a large obligation to
acquire by accident in exchange for a capability that already exists:
`CUSTOMER_ALLOWLIST` names people, deliberately and visibly, and an operator who
wants to give one person a code gives them a code.

So the three are **refused at publish**, not filtered out — a filter silently
dropped is a promotion offered to more people than the operator chose, which
looks exactly like a working coupon. The audience vocabulary is `role`,
`status`, `createdFrom`, `createdTo`, `updatedFrom`, `updatedTo`, derived from
the list contract's own parameters so it cannot drift from what the grid
exposes. `CouponRulebookVersion`'s classification is therefore **unchanged** by
this task.

### AC7 needs no `SavedView` change, and none is made

Authoring uses the operator's **own** views, on `resolveExportFilters`'s
precedent: sharing a view is sharing a way to LOOK at rows, which is not the
same act as building a promotion on them. A `PRIVATE` view works because its
author owns it — which is the whole of what AC7 asks. Somebody else's view and a
non-existent one give the same 404.

### The `list-query.ts` defect the risk note predicted: NOT live

The breakdown warns that `list-query.ts` claims clauses are _"ANDed by virtue of
being in one object"_. **That comment no longer exists** — `#560` replaced it
with the opposite, at `list-query.ts:424`, and ownership is now built under
`AND` for precisely the reason the note gives. No issue filed, because there is
nothing to file.

What DOES still exist is the same shape one level out —
`user.repository.ts:134`, `{ ...(p.filter ?? {}), ...toUsersWhere(p) }` — where
no key those two produce collides **today**. Filed as
[#694](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/694) at the
coordinator's direction rather than left in this description: an MR body is read
once, by one person, on the day it merges, and in six months nobody reconstructs
which four keys each side writes. It asks for a derived guard over the call
sites rather than a fix to `listUsers`, because the mechanism is the hazard and
`#560` already fixed the one instance that was known to collide. The audience
builder deliberately does not copy the shape.

### A migration, a column, and one key that goes the other way

`20260903202300_m55_rulebook_draft_audience` — `coupon_rulebooks.draft_audience_view_id`,
nullable, `ON DELETE SET NULL`. That is the **opposite** of the `RESTRICT` chosen
for a redemption's frozen version, deliberately: `SavedView.owner` cascades, so
`RESTRICT` would make deleting a departed operator's account fail on a promotion
nobody remembers, and `CASCADE` would delete the rulebook. What `SET NULL` costs
is the DRAFT's pointer and nothing else — every published audience keeps working
with the view deleted, its owner gone, or both, which is asserted.

## T55.5 — #671's two halves, in one task

Two events in a **new `watchlist` group**, both `transactional: true`.

**Why its own group (D-6).** Consent, not taxonomy. Folding price drops into
`stock_and_holds` would retroactively change what somebody who opted into "tell
me when it is back" had agreed to receive.

**And the default that follows is the whole feature.** A new group has no stored
preference for any existing account, so `defaultEnabledFor` decides whether
anybody ever receives one. Both halves of #671 are asserted through the SEND
path rather than over the flags — `consent.ts` is the code that decides, and it
is the code that was wrong:

- a person with **no `NewsletterSubscriber` row at all** gets the alert (AC2);
- a person with **no `NotificationPreference` row at all** gets it (AC13).

The two sabotages proved they are different mechanisms: flipping the group to
`marketing: true` broke AC14 and left **AC13 passing**, because `transactional:
true` short-circuits the consent check. One flag changes the default on the
surface; the other changes whether the send is gated at all.

### Three design decisions inside the detection

**Close-to-close, between periods (AC4).** The bar records the day's low, so a
price that fell to €80 at eleven and was back at €100 by noon is visible — and
alerting on it would tell a hundred people about a price nobody could buy at.
And it is "the previous BAR", not "yesterday": a sparse series is the design
(T55.3 AC3), so a product repriced on Monday and again on Friday has no Thursday
bar to be missing.

**A restock is a TRANSITION, reconstructed from the ledger.** `quantity -
sum(movements since the window)` compared against now: a unit qualifies only if
it was at zero or below and is positive now. Detecting on the LEVEL would tell
everybody about everything on the first sweep. `stock_movements` is append-only
and indexed on `(product_unit_id, occurred_at)`, which is exactly this query.

**Detection is a sweep, never the price write (AC11).** A price edit that fanned
out to every favouriter would put an unbounded send on an operator's request.
The sweep is the **seventh rider** on the queue the price sampler already uses —
its own job name, so its own cadence and its own dead letter — and it is DAILY
rather than six-hourly, because a close-to-close comparison run four times a day
re-reads one pair of bars and tells nobody anything new, while the dedupe key
absorbs the extra runs silently and the queue pays for them.

Idempotence is derived, not read: the key is `(event, entryId, day)` and
`notify()` combines it with the recipient, so a re-run collapses. A prior read —
"have we told them yet" — is a check with a race in it.

### Pinned counts and shared files

- **Notification events: 103 → 105**, and the number was obtained by
  **executing** the registry (`npx tsx -e` over `registry.ts` said 105), never by
  adding two to the literal. M56 adds one on a 103 baseline, so **the merged
  total is 106** — and it is whatever executing the file on the merged tree says
  rather than either lane's arithmetic. Reported to the coordinator.
- **`NOTIFICATION_GROUPS` gains `watchlist`** — a closed vocabulary, which the
  lane contract calls a rule that constrains other branches. There is **no
  pinned group count** to move (`groups.test.ts:82` asserts
  `toBeGreaterThan(0)`), verified rather than assumed.
- `test/helpers/queue-mocks.ts` gains `scheduleWatchlistAlerts` — the entry
  `conventions.test.ts` names when it is missing, and it named it.
- `test/endpoint/_meta/organization-scope-reads.test.ts` gains two exemptions
  with their reason: a scheduled sweep has no acting organisation, and what it
  reads is reached FROM one person's own favourite rather than by scanning a
  tenant's catalogue.
- `src/config/constants.ts` gains `WATCHLIST_ALERT_INTERVAL_MS`; `worker.ts` one
  import and one call.
- i18n: the group's label and hint in `en` and `fa`.

## T55.6 — trending, and the control case that caught a blind instrument

`Entry` gains three nullable columns — `trendingScore`, `trendingBasis`,
`trendingComputedAt` — and the public list gains its first `sort`.

**Columns on `Entry`, not an `EntryTrending` table.** The sort has to be
expressible as an `orderBy` on the model the list contract already declares; a
table would put a join — an aggregation-shaped read — back on the page path,
which is the one thing AC3 forbids. `Entry.viewCount` is already a materialised
cache on that row, so this is the shape the neighbour uses.

**Nullable is load-bearing, and there is deliberately no backfill.** An entry
nobody read in the window has NO score and is absent from a trending sort rather
than ranked last at zero (AC6) — the same sparse rule the price series follows
(T55.3 AC3). A `@default(0)` would rank the whole catalogue, and page four of
"popular now" would be an arbitrary slice of everything ever written.

### AC3 is the specification, and the control case is what makes it one

The forbidden implementation passes every functional assertion in the file: an
aggregation over `entry_visit_daily` per request produces exactly the same
ranking. Only the COST tells them apart, so `watchDailyReads` counts what the
request touched — the `entryVisitDaily` delegate and all four raw entry points.

The control case (`the refresh itself DOES read the series`) **failed on its
first run**, and that is the finding. The watcher spied on `$queryRaw` and
`$queryRawUnsafe`; the refresh writes with `$executeRaw`. So the instrument
reported "nothing touched the table" for a run whose entire job was to read it —
and the two AC3 assertions, both refusals, would have passed against a watcher
that could not see the thing they forbid. **This is the refusals-only trap for
the third time this milestone**, in its purest form yet: a spy is a check, and a
check that cannot see a positive proves nothing by returning a negative. The
control is now a permanent part of the file.

### The sort is DECLARED (AC11), and what that dragged in

`publicEntryListContract` lives beside the schema and is consumed twice —
`publicListQuerySchema` spreads its `queryProperties`, so the accepted values are
**derived**, and the read service calls `resolve` for the order and for the 400.
Asserted by identity (`toBe`), not by equality: a restated list that happened to
match would pass a `toEqual`.

Adopting the contract brings `ids`/`notIds` with it, which is what "adopting the
contract gets you the dimension" means in `list-query.ts`'s own words —
`IDSET_EXEMPT` is still empty and this lane did not add to it. Both are applied
in **both branches**: `publicContractClauses` in `content-query.repository.ts`
translates the predicate for the raw branch, on `SEARCHABLE_COLUMNS`'s precedent,
and **throws** on a column or operator it does not know rather than dropping it.
A filter that stops applying the moment the caller adds a term is the defect the
entitlement pair next door exists to make impossible.

### Three decisions worth the reviewer's attention

1. **`-trending` is popular-first, not `trending`.** AC1 says "`sort=trending`
   … descending". The contract's convention is `-` for descending, uniformly,
   and a single alias that reversed it would be the drift AC11 exists to
   prevent. **AC1 is met with the direction spelled the contract's way**;
   ascending is the least-read-first order, which is a real question ("what is
   nobody opening"). Called out rather than quietly reinterpreted.
2. **`q` + an explicit `sort` is a 400** (`content.sort_with_search`), the same
   refusal `entryListContract` already makes in the panel, in the same words.
   Relevance is not a column. Consequence: **AC2's `locale` does not compose with
   an explicit sort**, because `locale` scopes `q` and nothing else on this list.
   AC2 is **met for `terms`, `filter` and pagination** and **reported not met for
   `locale`**, with that reason.
3. **An explicit sort suppresses the pinned block**, matching the panel's
   documented interaction exactly: an editor's pin leads the DEFAULT order, and a
   caller who asked for "popular now" asked for popular now.

### Staleness is stated because the refresh is unconditional

`refreshTrending` runs on **every** engagement sweep, not only one that folded a
day: the fold happens once per civil day, but the window slides regardless as its
oldest day drops out. That is what makes the declared bound the sweep interval
(15 min) rather than a day. The price is that the update is **not** guarded by
`IS DISTINCT FROM` — the neighbour `refreshCachedViewCounts` is, and under that
guard `trendingComputedAt` would come to mean "when the score last CHANGED", so a
steadily popular entry would report a timestamp from last week. Bounded to
entries read within the window; nothing indexed changes when the score is equal,
so those rows update in place.

The payload's `computedAt` is the **oldest** score on the page, not the newest:
the age of a ranking is the age of the stalest thing in it. `basis` is `mixed` if
**any** row rests on a day recorded before classification existed (AC5) — a page
that is part-measured is not a measured page.

### AC8, confirmed against the real gate rather than assumed

`npm run spec:diff -- --base origin/main` classifies
`GET /content/{typeKey} — accepts a new optional parameter query:sort` as
**`request-parameter-added`, additive/informational**. Same for `ids` and
`notIds`, and `trending` in the response is `response-property-added`.

#### The disclosure differs from M56's, and the difference is measured

M56 can soften its own enum widening: its capability is unassigned by default,
so the enum's DOMAIN grows while no response's CONTENTS change. **Neither half
of M55's 13 is like that**, and a reader who carries M56's sentence across will
be wrong twice:

- `20260903202100_grant_coupon_publish_capability/migration.sql` inserts
  `coupon_publish:manage` for `role_sys_developer` and `role_sys_super_admin`
  (JOIN-guarded, so it is skipped only where the role does not exist — which on
  a real deployment it does). From the first request after deploy **every
  developer and super-admin sees a new value in `admin.capabilities[]`**.
- `describeNotificationPreferences` maps over **every** non-operator group that
  has channels — `notification-preferences.service.ts:176` — so **every user's
  `/me/notification-preferences` gains a whole `watchlist` group**, not a
  widened enum domain.

Both are intended, and both were verified by reading the migration and the
resolver rather than by assuming the neighbouring lane's answer transferred.
**Adopting a neighbouring lane's mitigation without checking it applies is the
same shape as adopting its baseline** — the round's own established failure.

⚠️ **The same run reports 13 BREAKING changes, none of them T55.6's** — every one
is `response-property-enum-value-added`, from T55.4c's `coupon_publish:manage`
capability and T55.5's `watchlist` notification group. Under the taxonomy in
`docs/api-versioning.md` this milestone's MR **must carry the `breaking-change`
label**. Flagged for the coordinator; it is a labelling decision, not a code one.

### Sabotage — predicted 3 failures, got 6, and the difference is the sabotage's fault

**Written before running:** replace the trending read path with a per-request
aggregation over `entry_visit_daily` that ranks ids in SQL. Expected to fail
exactly three cases — the two AC3 assertions, on `touched`, and the AC6 case
"loses its score when the window moves past its last read", because an
aggregation computed at read time has no window but the clock's.

**Observed: 6 failed / 21 passed.** The three predicted ones failed, with the
message they were written for:

> a trending page reached entry_visit_daily — the score is being computed per
> request: expected [ 'raw SQL over entry_visit_daily' ] to deeply equal []

The three extra failures — the ascending order, the term filter and the id set —
are **the sabotage being cruder than the implementation it stands in for**: it
hard-coded `DESC` and ignored the filters entirely, so those three cases were
failing a broken replacement rather than detecting the forbidden design. Recorded
as an over-fail rather than quietly counted as extra coverage; the rule the
coordinator wrote down (`a76f1a83`) is about a sabotage failing FEWER cases than
predicted, and its mirror is that a sabotage failing more has told you something
about the sabotage.

Restored with `git checkout --` and verified by `sha256sum -c` (OK).

### Registries and shared files T55.6 touched

- `prisma/schema.prisma`: three columns and one index on `Entry`, plus the
  migration `20260903204000_m55_entry_trending`. No new model, so no new registry
  row — the four fail-closed registries key on models and `Entry` is already in
  all of them (verified by running the model-gate block: 206 tests, EXIT=0).
- `src/services/settings/engagement-settings.ts`: `visit_trending_window_days`,
  default **7**, clamped to the visit retention (90) — a window longer than the
  rows live would shrink silently as the retention sweep caught up.
- `docs/endpoints/openapi.json` regenerated; `gen:inventory` and `gen:bundles`
  both clean. **No new endpoint**, so no bundle id is claimed by this task.
- No pinned count moved.

## T55.7 — the basis stopped being a disclaimer

`commerce.best_sellers` said `basis: "gross"` the moment a window held a refund,
with a note saying per-product attribution _"needs M40's claims"_. Those claims
landed in round 2. Units are now net of **accepted returned units**, and the
basis is `net_of_returned_units` — deliberately not the old `net_of_returns`,
which implies value, and no value is netted (AC6).

**The cohort is D-8's (b), and it is the whole of AC3.** The subtraction joins
`claim_items` to the ORDER LINE, so a return is taken off the window the unit was
**sold** in. Nothing looks at when the claim was raised — every fixture in the
new suite raises its claim five months after the window on purpose. Attributed
the other way, a claim accepted today would suppress a product that sold well
this month and leave the old window overstated for ever.

**A refund is not a return, and that is now assertable.** The old test's
interesting half was hidden behind the `gross` disclaimer: an order carrying
`refundedCents` with no accepted claim subtracts **nothing**, because money
coming back and units coming back are two different events. That is what the
rewritten T43.2a case now asserts.

### AC4 could not have failed, until the fixture was fixed

The first version of the AC4 case gave its REJECTED and PENDING claim items
`accepted_qty = 0`. Both an implementation that filters on `outcome = 'ACCEPTED'`
and one that does not would then answer identically — **the discrimination gap
this milestone has now hit for the fourth time**, and the reason the DoD's
sabotage would have passed. `accepted_qty` is a number an inspector records and
`outcome` is the decision taken about it; they are two columns precisely because
a counted claim can then be refused. The fixture now sets them independently, so
without the filter that line nets to zero instead of five.

### Changed expectations in T43.2a's suite (AC7), each with its reason

1. **`meta.basis`: `net_of_returns` → `net_of_returned_units`** on a clean
   window. The name changed because the figure did: it is computed now, and it
   is about units.
2. **`meta.basis` on a window holding a refund: `gross` → `net_of_returned_units`.**
   The report no longer downgrades its own answer; there is nothing left pending.
3. **`basisNote` matching `/M40/` → asserting the absence of it**, plus the new
   rows-level assertion `{ units: 2, unitsGross: 2, unitsReturned: 0 }`. A note
   that outlives its condition is worse than no note.
4. **`report-query-budget.test.ts`: `commerce.best_sellers` 2 queries → 1.** The
   second statement was `windowHasRefunds`, a probe whose only job was to decide
   whether the report could claim to be net. It is deleted rather than kept for
   the count's sake, and the returned units ride the single ranking statement as
   a `LEFT JOIN`. **This is a pinned number this lane moved** — reported here as
   the registry protocol requires.

No expectation was adjusted until a new number passed; each of the four is a
consequence of a decision written down above it.

### Sabotage — predicted 1 failure, got exactly 1

**Written before running:** remove `WHERE ci.outcome = 'ACCEPTED'` from the
returned-units subquery. Expected the AC4 case alone to fail, on the specific
figure — six sold, all six now counted back — with the other 32 cases untouched
because every one of them uses accepted items only.

**Observed: 1 failed / 32 passed**, and the numbers were the predicted ones:

> expected `{ units: 5, unitsGross: 6, unitsReturned: 1 }`,
> received `{ units: 0, unitsGross: 6, unitsReturned: 6 }`

Restored with `git checkout --` and verified by `sha256sum -c` (OK).

### Registries and shared files T55.7 touched

- `src/repositories/reports/commerce-report.repository.ts`: `BestSellerRow`
  gains `unitsGross` and `unitsReturned`; `windowHasRefunds` **deleted** (no
  other caller — grepped, not assumed).
- `src/services/reports/definitions/commerce.reports.ts`: two new integer
  columns, `meta.netAsOf`, one rewritten note. No new report key, so the report
  registry's own pinned count does not move.
- No schema change, no migration, no endpoint, no i18n key.

## T55.8 — `sale_period`, and the guard that has only one copy

`ProductUnit` gains `saleFrom` and `saleTo`, both nullable, both **inclusive**,
both `DATE`. A product outside its window stays PUBLISHED, listed and indexed;
only the buying is refused. That is the whole feature — seasonal availability
without unpublishing, which was always available and is what this exists to
avoid.

**One guard, three doors.** `resolveSaleWindow` is asked by adding to a cart, by
re-resolving a cart that has sat open, and by placing a reservation. Two guards
would be two answers and the one that drifted would be whichever door had no
test. The cart's line resolution asks it **once for the whole basket**, not once
per line.

**Civil dates, in the shop's zone (AC8).** "On sale until the 31st" means the
whole of the 31st where the shop is. At 23:00 UTC it is already tomorrow in
Auckland, so a guard comparing instants would still be selling — the AC8 case
asserts exactly that, by resolving the same window against the UTC day and the
Auckland day and getting opposite answers.

### Which failures refuse a purchase, and which make a product look broken

The coordinator asked for this distinction explicitly, so it is stated rather
than implied.

**"Refuse this purchase"** — all three doors, and none of them is an error state
of the product:

- add to cart outside the window → **409** with `cart.sale_not_started` or
  `cart.sale_ended`, each naming its own date;
- reserve outside the window → the same two keys, from the same function;
- a basket that outlived the season → the line leaves with
  `reason: "out_of_season"`, the same treatment a line whose piece was sold
  already gets, and a **different word** from `sold` because it is a different
  thing to tell a customer.

**"This product is broken"** — nothing in this task can produce it, and that is
by construction:

- a product with **no unit rows at all is ON SALE**. The implicit unit is minted
  lazily by the first path that needs it, so "no rows yet" means nothing has
  restricted this product. Treating an empty list as closed would make every
  brand-new product unbuyable until something happened to touch its stock;
- an **inverted window cannot exist**: `product_units_sale_period_ordered` is a
  CHECK constraint, so the write fails and the storefront never sees it;
- a **listing never resolves the window** and reports `saleWindow: null`, which
  is deliberately a different answer from `{ open: false }` — a storefront that
  could not tell "not resolved" from "closed" would grey out its buy button on
  every card.

### AC7 is met by the DATABASE, not by an admin write — because there is none

There is **no admin endpoint for a product unit anywhere in this codebase**: no
route, no controller, no write service. Units are minted implicitly and mirrored
from their entry. So the AC's "an admin write with `saleFrom >= saleTo` is
refused naming both fields" has nothing to attach to, and a service-level
validator on a path that does not exist would be an unreachable guard — worse
than none, because it reads as coverage.

The invariant is a **CHECK constraint** instead, which is stronger: it holds for
the seed, for an import, for a future endpoint, and for anything written
straight to Prisma. **Reported as met in substance and NOT met as written** — the
field-level 400 belongs to the milestone that adds the endpoint, and no i18n key
was added for a message nothing throws.

One deviation inside it: the constraint is `sale_from <= sale_to`, not `<`. The
bounds are inclusive, so an equal pair is a **one-day sale**, which is a real
thing a shop asks for, and refusing it would be refusing the feature's smallest
useful case.

### A finding the fixture surfaced: the lazily-minted unit has no window

The first version of the AC6 cases created their own `ProductUnit` row. The
cart's line resolution then **minted the implicit unit itself** — that is where
`ensureImplicitUnit` runs — leaving the product with two units, one seasoned and
one not, and "any unit still on sale keeps the product on sale" made the season
invisible. The rule is right for a product with several variants and the fixture
was wrong for a product with one, so the fixture now seasons the product's own
implicit unit. **The behaviour is worth a reviewer's attention**: a shop that
adds a seasonal variant to a product does not take the product off sale, which is
correct, and a shop that seasons the product itself does.

### A third copy of "what civil day is it there" was avoided

`priceDayKey` (T55.1b) and `dayKey` (M44's visit fold) were two four-line copies
of the same question, and this task needed a third. Instead `civilDayKey` now
lives once in `src/services/reports/period.ts` beside `civilDate`, and all three
callers use it. Behaviour-preserving — the two originals differed only in
whether they padded a year below 1000, and the shared one pads.

### Sabotage — predicted 5 failures, got exactly those 5

**Written before running:** delete the `saleTo` half of the openness test, so a
closed season reads as open. Expected exactly five failures — AC2's own case,
AC6's closing-season case, the AC8 zone case, and the two multi-unit cases that
turn on an ended window — and expected **AC1's cases to keep passing**, because
they turn on `saleFrom` and a broken `saleTo` has nothing to say about them.

**Observed: 5 failed / 15 passed**, exactly those five. AC2's case failed on its
OWN criterion — the cart RESOLVED instead of refusing, so the assertion received
a cart where it expected `messageKey: "cart.sale_ended"`. That is the shape the
DoD asked for: a `rejects.toThrow()` would have been satisfied by AC1's refusal
firing for the wrong reason, and the key is what tells the two rules apart.

Restored with `git checkout --` and verified by `sha256sum -c` (OK).

### Registries and shared files T55.8 touched

- `prisma/schema.prisma`: two columns on `ProductUnit`; migration
  `20260903205000_m55_product_unit_sale_period` with the CHECK constraint. No
  new model, so no registry row moves.
- `src/i18n/messages/{en,fa}/cart.ts`: `cart.sale_not_started`,
  `cart.sale_ended` — two keys, in both catalogues.
- `test/endpoint/_meta/organization-scope-reads.test.ts`: **one**
  `DELIBERATELY_UNSCOPED` entry with its reason. The gate named it; a storefront
  cart has no acting organisation, and the read is addressed by the entry ids the
  caller already holds, which is a tighter bound than an organisation filter.
- `src/services/content/content-view.ts` and the public entry schema gain
  `saleWindow`. Additive: `response-property-added`.
- No pinned count moved, no queue, no new endpoint, no bundle id.

## What the FULL suite caught that eight sets of targeted runs did not

Four files, eight failures, and every one of them a fail-closed guard doing its
job. Recorded here because three of the four had nothing to do with the task
that broke them.

**1. The composed-page contract, and a field that should never have been there.**
`saleWindow` was resolved whenever a price COULD have been — which included
every article, on the page-composition path. The contract snapshot named it
immediately. The fix is the honest condition rather than a new snapshot: the
window is resolved **exactly when a PRICE was**, because a thing with no price
is not a thing anyone can buy. An article now pays nothing and says nothing.

**2. …and then the key was still there, as `null`.** Present-and-null is still a
payload change, so the field is now **ABSENT** when it was not resolved. Every
payload that had no window before this column existed is byte-identical again.
An absent key and a present `{ open: false }` remain different answers, which is
what the storefront needs.

**3. The one-of-one golden master (M38 D38.4), regenerated deliberately.** A
product's payload genuinely does gain `saleWindow` — that is AC5 — so this is a
payload change the fixture has to record. Regenerated with
`UPDATE_GOLDEN_MASTER=1` and then **diffed**: `+12 lines, -0`, four occurrences
of `"saleWindow": { "open": true }` and nothing else. Regenerating without
reading the diff would have blessed whatever else had drifted.

**4. The input-bounds ratchet (#532) — from T55.4c, three tasks earlier.** The
rulebook endpoints shipped **17 unbounded request inputs** across create, patch
and preview, and no targeted run of mine touches
`test/endpoint/_conformance/`. All 17 are now bounded rather than baselined:
`RULES_MAX = 100` on the draft and published arrays, `ID_MAX = 64` on every id a
caller may name, `maxItems: 50` on the preview's collection and tag arrays, and
`maximum` on the five preview integers (`PREVIEW_AMOUNT_MAX`,
`PREVIEW_COUNT_MAX`). `docs/endpoints/input-bounds-baseline.json` is **not**
touched — the debt goes down, never sideways.

The lesson is the ordinary one and it is worth stating plainly: **a milestone's
targeted runs are chosen from what it changed, and the guards that matter are
the ones nobody would think to name.** The full suite is not a formality at the
end; it is the only run that looks where the author was not.

## Registries touched so far (T55.1a)

`EntryPriceHistory` is declared in **four**, not three — the fourth was found by the gate rather than
by the checklist:

| registry                          | declaration                                                                                                                                              |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `personal-data.ts`                | `holds: "none"` — a price names nobody, and the audit question is `ChangeRecord`'s                                                                       |
| `scoped-tables.ts`                | `scoped("Entry")` — through the parent, on `EntryVisitDaily`'s precedent                                                                                 |
| `retention/policy.ts`             | `retained()` — a purged bar is a permanent hole; the price it recorded was overwritten in place                                                          |
| `content/duplicate/model-copy.ts` | `copy: "skip"` — **caught by `entry-copy-behaviour.test.ts`, not by me.** A duplicate that inherited a six-month price chart is worse than one with none |

**No row factory in `organization-leakage-matrix.test.ts`**, because the model carries no organisation
column of its own and `scopingColumns()` does not yield it. That is **not coverage** — what covers it
is `organization-scope-reads.test.ts`, and M53's MR 1 widened that scan to files reading through a
transaction client.

**Nothing in `export-bundle.test.ts`'s maps**, and the absence is now asserted — see below.

### Shared files T55.1b touched

| file                                                                  | what                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/endpoint/_meta/organization-scope-reads.test.ts`                | **one exemption**, with its reason: `price-history.service.ts → observePrice`. It is a WRITER — the admin path has already resolved and authorised the entry through `requireEntry`, the sampler is a scheduled sweep with no acting organisation, and nothing it reads is returned to any caller. Reported because the exemption list is a ratchet. |
| `test/helpers/queue-mocks.ts`                                         | `schedulePriceSampling` — one entry, not two, because no queue was added                                                                                                                                                                                                                                                                             |
| `src/lib/queue/queues.ts`, `src/worker.ts`, `src/config/constants.ts` | the sampler's scheduler and its six-hourly interval                                                                                                                                                                                                                                                                                                  |
| `src/repositories/catalog/entry-price.repository.ts`                  | `saveEntryPrice` takes an optional transaction client, defaulting to `prisma`, so the price and its bar commit together                                                                                                                                                                                                                              |

## A structural rule added, and announced

`test/integration/export-bundle.test.ts` gained one case: **a model that is not `holds: "personal"`
may not appear in `SECTION_OF` or `DEFERRED_SECTIONS`.**

The two checks already there both start from `holds: "personal"`, so between them they said nothing
at all about a `holds: "none"` model — and a bundle is ONE PERSON's export, so a section built from a
table about the shop would render shop-wide rows into it. That is a leak in the opposite direction
from the one the file was built to catch.

Measured before adding it: **0 offenders, 67 declared sections, 0 deferred.** So it is a ratchet over
a state that is already correct, not a demand on anyone. The coordinator has been told, because a
guard is a change to every branch in flight and not only to this one.

## Findings

- **The rules are not frozen today.** `OrderCoupon` stores only `couponId` and
  `order-rules-snapshot.ts` stores only `couponCodes: string[]`. The money is frozen; the rules that
  produced it are not, so editing a live coupon silently rewrites the reasoning behind every order it
  ever discounted. **Filed as
  [#687](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/687)** (`type::bug`,
  `priority::high`, milestone M55) with the evidence, and linked from #555 with a note saying the
  invariant is being **established**, not preserved. T55.4b is what closes it and it is the one #555
  sub-task that must not be cut.
- **A `SavedView` is not durable**: `owner` is `onDelete: Cascade`, so a departing operator deletes
  even a `ROLE`- or `ALL`-scoped view. `SavedViewScope` exists so a view can belong to a role or to
  everyone; the foreign key says it belongs to one account. Two decisions, each right alone, about
  the same row. Relayed to the M57 lane, which is filing it — and which corrected my framing: T57.8
  **dereferences** a view for its filters and records the resolved values (M42's `TransferJob.filters`
  already requires that), so it is T57.10's **scheduled** export, holding a durable reference, that
  inherits the failure. Both lanes independently reached the same answer as D-3: dereference at
  authoring time, store the result, never read the view again.
- ~~**`SKIPPED_BY_BLOCK_ALLOCATION` does not exist in the tree.**~~ **Withdrawn — it does exist**, at
  `test/unit/endpoint-bundles.test.ts:304`, read at `:377`, and named twice in this lane's own round
  brief. My search ended in `| head -8`: eight real lines came back and none was the one that
  mattered. **A truncated search read as a complete result** — the third instance this round of an
  instrument answering confidently while measuring the wrong thing, after a stale database and an
  empty-corpus guard. Rule taken: _before believing a negative result, confirm the search could have
  found a positive; count the matches before reading them._ The obligation stands: `T30.141`–`T30.144`
  go into that map, **last**, once the real count is known. `RESERVED_BY_ANOTHER_LANE` is empty at
  dispatch and this lane does not touch it.
- **A bundle claims by first OpenAPI tag, but `include` narrows it.** Two bundles may share an area
  when their `include` prefixes are disjoint, which is how `T30.135` coexists with the rest of
  `profile`; **43 of 102 bundles declare no `include`** and are the ones that collide. Accepted by
  the coordinator and relayed to the other lanes.

## What the merger must do — read this before merging, not after

Measured by the M56 lane with `git merge-tree` over every pair in the round, and
repeated here because a merge-time obligation belongs in the description read at
the moment of merging.

- **`src/services/notifications/events/registry.test.ts`** conflicts with M56.
  This branch writes **105**, M56 writes **104**, and both are correct on their
  own branch. **The merged answer is 106**, and it must be obtained by
  **executing the registry on the merged tree** — never by adding a delta to
  whichever literal survives the conflict. On this branch it was derived that
  way: `npx tsx -e '…notificationEvents.length'` → `EVENTS= 105`.
- **`test/endpoint/_meta/list-pagination-contract.test.ts`** conflicts with M56:
  each lane appends an `EXEMPT` entry. **Take both.**
- **`scripts/endpoint-inventory/bundle-map.ts`** conflicts with M68 and M57, and
  **does NOT resolve by taking both sides.** Git absorbs the trailing `],`,
  `},` and `];` that both halves need, so stripping the markers **nests one
  bundle object inside the other's `extraAcs` array** — valid-looking and wrong.
  Insert `],` and `},` at the divider; `tsc` catches it if you do not. Measured
  in the coordinator's rehearsal, where it recurred on M57's merge too. **Append
  only, never reflow** — the ids are contiguous and renumbering desyncs the
  issues already cut from them.
- **`docs/endpoints/INVENTORY.md`, `RATE-LIMITS.md`, `endpoints.graph.mmd`,
  `docs/endpoints/openapi.json`** are generated and conflict in every pair. Take
  **either** side and run `npm run gen:inventory && npm run gen:bundles`. A
  hand-merged 456-row table is a table nobody can trust again.
  `docs/milestones/M30-endpoint-qa-performance.md` conflicts too — take **both**
  sides there.
- **Label the merge request `breaking-change`.** `npm run spec:diff --
--base origin/main` reports 13 breaking changes, **none of them from the last
  three tasks**: every one is `response-property-enum-value-added`, from
  T55.4c's `coupon_publish:manage` capability and T55.5's `watchlist`
  notification group. See `docs/api-versioning.md`. This branch's own additions
  — `query:sort`, `query:ids`, `query:notIds`, the `trending` block and
  `saleWindow` — are all additive.

### Two more, found by the coordinator's five-lane merge rehearsal

**`npm ci` after merging this branch, before trusting any suite result.** M55 is
the round's only lane adding a runtime dependency — `isbot@5.2.2`, in
`dependencies` with the lockfile updated in the same commit (T55.2a). The merged
lockfile installs cleanly, but a stale `node_modules` will fail like a
regression rather than like a missing package.

**`test/harness/db-reset-plan.test.ts` fails on the merged tree — a defect in
M53 MR 2's new guard, not in this schema. Filed as
[#695](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/695).** That
guard requires every edge inside a foreign-key cycle to be `ON DELETE CASCADE`,
on the reasoning that such a cycle "cannot be emptied in any order". The coupon
rulebooks are a cycle:

```
coupon_rulebook_versions.rulebook_id  → coupon_rulebooks         CASCADE,  NOT NULL
coupon_rulebooks.published_version_id → coupon_rulebook_versions SET NULL, nullable
```

Verified in `20260903202000_m55_coupon_rulebooks/migration.sql:128,134` and in
the schema at `publishedVersionId String? @unique … onDelete: SetNull`.

**The schema is not changing.** `published_version_id` as `CASCADE` would mean
deleting one version deletes its entire rulebook — in a model whose whole point
is that versions come and go while the rulebook and its codes persist. The
guard's premise is what is wrong: this cycle **can** be emptied, versions first,
because the `SET NULL` clears the pointer before the rulebooks go.

The proof is not an argument, it is a measurement: in the same run that failed
the guard, **six `coupon-rulebook*` test files passed**, every one of them
calling `resetDatabase()` in `beforeEach`. The reset emptied both tables
thousands of times while the guard asserted it could not.

### A correction: three tasks cited the wrong issue numbers

Found while assembling the `Closes` lines, by listing the milestone's issues
instead of trusting what I had written. **T55.6, T55.7 and T55.8 cited `#563`,
`#564` and `#565`, which are M30 endpoint-QA issues** — `T30.83`, `T30.84` and
`T30.85` — and have nothing to do with this milestone. I had pattern-matched
them from `#556`, the price-history issue, rather than reading them off the
milestone.

The real issues, verified against `projects/689/issues?milestone=M55…`:

| task  | cited  | actual                                   |
| ----- | ------ | ---------------------------------------- |
| T55.6 | `#563` | **`#426`** — IDEA-44.1, Trending content |
| T55.7 | `#564` | **`#666`** — Best sellers net of returns |
| T55.8 | `#565` | **`#250`** — IDEA-38.5, `sale_period`    |

Every occurrence in the source, the tests, the schema and the migration is
corrected. **Three commit MESSAGES still carry the wrong number** — `20565463`,
`44b26a4b` and `3fd58526` — and are deliberately left alone: the branch is
pushed and the coordinator has already rehearsed a five-lane merge against these
SHAs, so rewriting them to fix a comment would invalidate that measurement for
no gain. The correction is recorded here and in the code instead.

**What the error would have cost if it had reached the `Closes` lines:** three
unrelated M30 issues closed by an M55 merge, and three real ones left open. It
was caught only because the `Closes` lines were built from a query rather than
from memory — which is now the rule I would give anyone else: the issue list
comes from the tracker, never from what the commits say.

### The close set is verified as a SET, before the merge, not as a count

`closes_issues` returning `8` is not evidence that the right eight parsed. It is
the same instrument my own merge instruction warns against two sections down —
a count cannot tell a missing reference from a stray one, because one of each
leaves the number unchanged.

So the check is a diff, and it was run against the live merge request after the
last description edit:

```
parsed : [250, 426, 429, 434, 555, 556, 666, 687]
wanted : [250, 426, 429, 434, 555, 556, 666, 687]
missing: []   EXTRA: []   IDENTICAL: True
```

Then every issue reference in the description was audited for an accidental
closing keyword, because GitLab's set includes `Fixing`, `Fixes`, `Resolves`
and more — a sentence _about_ an issue can close it. **`#695` and `#532` appear
bare and must stay that way**: #695 is M53's guard defect, whose fix is on !122,
and #532 is the input-bounds ratchet this branch pays down rather than closes.
Both verified to carry no keyword.

This direction is worth naming because the two failures are opposite and both
survive a count: a reference silently **dropped** (which happened here, all
eight of them, at 106 KB) and a reference silently **added** (which happened on
!120, where a warning sentence beginning _"Fixing #691 alone converts…"_ closed
the very issue it was protecting).

### GitLab will not parse `Closes` out of a description this long

The merge request's first description was **this whole report**, 105,928
characters. GitLab accepted it, rendered it, and **silently declined to extract
the eight `Closes` references** — `projects/689/merge_requests/121/closes_issues`
came back `COUNT 0` with every line present and correctly spelled in the stored
description. Replacing the body with a ~10 KB proportional summary that links
back to this file made the same eight refs parse immediately.

Caught by **asking the API what the merge request would close** rather than by
looking at the page, where nothing says anything is wrong. Worth knowing for
the next lane with a long report: the report belongs in the branch, and the
description belongs under the limit.

## The gate

Two numbers, because the branch was gated once on its own and again after
merging `main`. **The second is the one that matters** — it is the tree being
proposed. Every command unpiped, with its exit code read on its own line.

### On the merged tree, which is what is being merged

`main` moved three times while this branch was finishing: `634fd35b` brought
M68's refund-attempt desk, `41c5005d` brought M53's suite economics, and
`215358f8` brought M56's operator safety. All three are merged in, as **merge
commits rather than a rebase** — the queue behind this branch is planned on its
head.

| command                      | result |
| ---------------------------- | ------ |
| `npm run typecheck`          | `0`    |
| `npm run lint`               | `0`    |
| `npm run build`              | `0`    |
| `npm run format:check`       | `0`    |
| `gen:inventory:check`        | `0`    |
| `gen:bundles:check`          | `0`    |
| `gen:collection:check`       | `0`    |
| `gen:index:check`            | `0`    |
| `spec:diff --allow-breaking` | `0`    |
| `TEST_WORKERS=5 vitest`      | `0`    |

**680 files, 6841 passed, 1 skipped, `EXIT=0`**, 672 s, no `FAIL` in the log.
The absence of `Unhandled` is checked rather than assumed: a suite can print
"all passed" and exit non-zero on a rejection no assertion can see.

**The gate is ten commands, not six.** Four were being run by CI and by nobody
locally: `gen:collection:check` (`.gitlab-ci.yml:220`), `gen:index:check`
(`:221`, arrived with M53), and `spec:diff` against the merge-request diff base
(`:252`). `gen:collection:check` **failed on this branch** before the
regeneration, listing ~97 stale `.bru` files. It had never been in the
documented gate, so every lane's green gate had been silent about it — the safe
answer and the broken answer were the same answer, which is this milestone's own
finding pointed back at its own process.

`spec:diff` reports **13 breaking changes**, accepted because the merge request
carries the `breaking-change` label — CI passes `--allow-breaking` when it does
and fails when it does not. They are the 13 already disclosed under _What the
merger must do_; M68's `order_refund_resolve:manage` joins the same capability
enum lines rather than adding new ones, so the two lanes' additions collapse
into one surface instead of compounding.

### On the branch alone (`1efe2326` baseline), before the merges

**665 files, 6629 passed, 1 skipped, `EXIT=0`.** The baseline this branch
started from — `main` at `1efe2326` — was **645 files, 6341 passed, 1 skipped,
EXIT=0**, so the milestone itself adds **20 files and 288 tests**. The larger
figures above additionally contain M68's and M53's.

## Merging `main`: what it cost, and the two things that caught it

Five conflicts on the first merge, all of them in shared registries and all
predicted:

- `docs/endpoints/INVENTORY.md`, `docs/endpoints/RATE-LIMITS.md`,
  `docs/endpoints/endpoints.graph.mmd` and the generated bundle block of
  `docs/milestones/M30-endpoint-qa-performance.md` — **all four generated**. One
  side taken, then regenerated. The M30 document is the one that looks
  hand-written and is not: its conflicts were its own totals, 647 against 642,
  and "take both sides" would have left two contradicting counts in one file.
- `scripts/endpoint-inventory/bundle-map.ts` — **the shared-token case.** Both
  lanes appended a bundle object at the end of the array, so both halves need
  the same trailing `],` and `},`, and git absorbed them into the shared
  context below the divider. Stripping the markers nests M68's bundle inside
  M55's `extraAcs` array. The closers are re-inserted at the divider instead.

Regenerated in dependency order — `gen:collection` reads the `openapi.json`
that `gen:inventory` writes, so running it first checks the collection against a
stale spec and passes a check that means nothing. Result at that point: **104
bundles, 649 endpoints** (640 + this milestone's 7 + M68's 2), 733 collection
files; **656 endpoints and 740 collection files** after M56 arrived. The
eleven new and four deleted `.bru` files under `admin-coupons` are one
renumbering, not a loss: entries are numbered by position within their folder,
and the rulebook requests sort above the coupon ones.

### The merge needed `prisma generate`, and only `tsc` said so

First static run after the merge: `TYPECHECK=2`, `LINT=1`, `BUILD=2` — every
error inside M68's files, complaining that `RefundRefSource` and `refundRef` do
not exist. Nothing was wrong with M68. The schema arrived with the merge and the
**generated client did not**, so the whole diagnosis pointed at somebody else's
code. `npm run prisma:generate`, then `prisma migrate deploy` against both
`DATABASE_URL` and `TEST_DATABASE_URL`, and all three returned 0.

M68's three migrations are timestamped after this milestone's two, so there is
no ordering hazard in either direction.

### The reservation trap fired here in the variant a type system cannot see

`origin/main` carries M68's refill of `RESERVED_BY_ANOTHER_LANE`, which reserves
**140–144 for M55** — true when M68 wrote it, false the moment it met this
branch, where `T30.140` is a real bundle and 141–144 are already on the
permanent skip list.

Another lane hit the same map differently: two identical blocks merged into one
object literal, ten `TS1117` duplicate-key errors, and
`endpoint-bundles.test.ts` **green at 19/19** — the runtime takes the later key,
so the map is identical either way and no test over it can tell.

Here it was the mirror image. A reservation and a permanent skip live in **two
different objects**, so a contradiction between them is not a duplicate key and
`npm run typecheck` returned **0**. What caught it was the self-cleaning
assertion, failing with `Expected [] / Received [140]` and naming nothing else.

Neither instrument subsumes the other, and each looks like sufficient coverage
from inside its own failure. **After a merge, run both.** Retired in
`445c4ae6`, in the merge that made the entry false rather than in a sweep
afterwards.

### The third merge, and the pinned count it collided on

`215358f8` (M56) landed while this branch was being gated, and brought five
conflicts of three kinds. The generated three resolved as before. The other two
are the interesting ones, and they are opposites:

**`src/services/notifications/events/registry.test.ts` — the pinned count.**
Two lanes raised the same literal from the same 103 baseline: this one to 105
(`catalog.favourite_price_drop` and `catalog.favourite_back_in_stock`, T55.5,
#556), M56 to 104 (`ops.export_quota.exceeded`, #379). **Both were right
locally and both are wrong here**, which is exactly the escalation the
parallel-lane protocol names. Resolved by **executing** the registry on the
merged tree — `npx tsx -e` over `registry.ts` said **106** — and not by adding
the two deltas. The arithmetic would have given the same answer this time; that
is not a reason to trust it, because the arithmetic is right only while nobody
adds an event in a third lane, and it cannot tell you which case you are in.

**`test/endpoint/_meta/list-pagination-contract.test.ts` — take both sides.**
Four exemption entries, two per lane, each unrelated to the other and each
carrying its own reason. This is the one file in the merge where the lazy
resolution is also the correct one, which is worth saying out loud next to a
conflict where it would have been wrong.

`bundle-map.ts` auto-merged this time. That was checked rather than trusted: the
id list was diffed against `origin/main` and comes to exactly `origin/main` plus
this branch's `T30.140`. `gen:bundles` passing proves every endpoint has a
bundle; it does not prove no bundle was lost.

**A staleness the assertion cannot catch, left for the coordinator.** M56 has
landed and claimed none of 145–149, so those five reservations now say "another
lane holds this and has not landed it yet" about a lane that has. The
self-cleaning assertion is silent because it only fires when a reserved id
EXISTS. It is not edited here — pruning another lane's block is the
coordinator's call, and the file documents over-reserving as the safe direction.

## Left to do

Nothing. Awaiting the coordinator's merge — this lane does not merge.
