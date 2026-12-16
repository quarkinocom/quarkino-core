# M66 — Engagement & Discovery Depth

**Branch:** `feat/m66-engagement-discovery-depth` · **Base:** `6a3f2b68`
**Breakdown:** [`docs/milestones/M66-engagement-discovery-depth.md`](../milestones/M66-engagement-discovery-depth.md)

## Summary

M44 measured **that** something happened — a page was read, a thing was favourited. M66 asks **how
much, and what it implies about something else**. Both moves make the same trade in the same
direction: a finer measurement of an individual, and an inference drawn across individuals. So this
is a small milestone whose entire difficulty is privacy, and whose data model already contained the
discipline to get it right.

`EntryVisit` and `EntryVisitDaily` were built with the trade written into their doc comments: **the
evidence is short-lived and the measurement is permanent.** M66 either inherits that shape or quietly
abandons it — and "quietly" is the operative word, because a separate depth table with its own
lifetime would look identical in a diff.

## Scope

| task                                  | issue | state   |
| ------------------------------------- | ----- | ------- |
| T66.1 — the depth beacon              | #427  | ✅ done |
| T66.2 — folding depth into the series | #427  | ✅ done |
| T66.3 — related content               | #430  | ✅ done |
| T66.4 — saved searches                | #433  | ✅ done |

---

## T66.1 — The depth beacon: an untrusted claim, bounded (#427)

**Commit:** `a5e2f544`

Everything hard about this follows from one sentence: **it is an inbound write surface that anonymous
callers post numbers about themselves to**, delivered by a transport that is fire-and-forget,
unordered, retried by the browser and forgeable by anybody with a terminal.

- 🔒 **Bounded on arrival, and the bounding is recorded.** A number the server repeats without
  clamping is a number an attacker chooses. `depthClamped` exists because a series computed from
  bounded values means something different from one computed from reported ones, and an analyst who
  cannot see the difference reads the first as the second.
- 🔴 **`GREATEST` in one statement.** The obvious implementation reads, compares and writes — which
  two beacons arriving together both pass, the second overwriting the first's larger value. Letting
  the database decide makes a duplicate a no-op and delivery order irrelevant **by construction**,
  which is AC 3, AC 4 and AC 5 in one expression. The natural implementation is `+=`, and under this
  transport `+=` measures the reader's network conditions rather than their attention.
- 🔴 **A beacon never INSERTs.** One for a visit that was never recorded matches nothing and changes
  nothing — otherwise a client could inflate an entry's read count by posting progress for a page it
  never opened.
- 🔒 **No new identifier.** The visit's own dedupe key is reused: `u:<id>` signed in, the rotating
  `v:<hash>` otherwise. A second derivation would be a second way to recognise a visitor, added to a
  feature about paragraphs.
- **The columns live on `entry_visits`**, so depth purges with the visit. That is the whole trade,
  and putting it anywhere else would have abandoned it invisibly.

**One thing this task changed beyond its own scope:** the read gate is now one function.
`assertReadableEntry` makes the same three refusals in the same order as the full read, so a beacon
for something the caller may not see is the same 404 they would get asking for it — rather than a
cheaper, subtly more permissive check written beside it.

## T66.2 — Folding depth into the series (#427)

**Commit:** `469a43f1`

🔴 **A completion rate, deliberately not an average** (D66.2b). Reading depth is **bimodal**: people
leave in ten seconds or read to the end, and few stop in the middle. A mean over that population
describes nobody — half at 5% and half at 95% reports 50%, a figure no reader experienced, handed to
an editor as "average depth" and acted on as typical. The test fixture is deliberately bimodal,
because a uniform one makes every aggregate look reasonable.

Two counts are stored and the rate is derived, never stored — the same rule `visits - botVisits`
follows. Summing daily **rates** would weight a day with three readers like a day with three hundred,
which is the classic "average of percentages" error and has its own test.

- **All three columns nullable with no default.** A day folded before depth existed was **not
  measured**, which is a different fact from "nobody finished" — the same distinction that made
  `bot_visits` nullable, and the reason no historical number moves.
- 🔴 **The rate is suppressed below a declared floor, not caveated.** "Two of three finished" reads
  as 67% and moves an editor exactly as much as 67% over three hundred, because a percentage looks
  like a percentage. A caveat relies on being read. The sample count is always reported, so "not
  enough readers yet" stays distinguishable from "nobody finished".
- **`coveragePercent` in `meta`**, because a depth exists only if the reader's browser sent a beacon —
  an ad blocker, a crashed tab or a closed laptop all prevent it. The gap between `visits` and
  `depthSamples` is the measurement's coverage, stated as a figure rather than a caveat.

## T66.3 — Related content: precomputed, floored, unable to name anybody (#430)

**Commit:** `56098409`

The query is easy. The reason to be careful is that this product ships to instances that start with
three users, and **every instance passes through that state**.

🔒 **A pair is related only once five distinct people have saved both — absent below that, not
weaker.** A pair supported by one person is not a weak recommendation; it is **a public statement
about one identifiable person's list**, printed on the page of something they saved, and on a small
instance the reader often knows exactly who that is.

🔴 **The floor is a constant, not a setting**, and this is the one place in the round where
configurability was argued against. Elsewhere a setting wins because two real businesses have two
genuinely correct answers. Nothing equivalent is true here: **no business wants less privacy as a
real requirement.** What somebody actually wants is recommendations on an instance with four users —
and made settable, the floor gets lowered for that reason, by somebody who did not know what the
number was for. That real problem has its own right answer (IDEA-66.4, content-based related items,
which work on an empty instance by construction). **The database carries the floor as a `CHECK`
constraint too**, so lowering it takes a migration and a conversation rather than an edit.

- **Only `favourite` feeds it** (D66.2a). Two people both waiting for a price drop on two expensive
  items **share no taste — they are both merely waiting**, and a recommender built on `watch`
  recommends "other things that are expensive".
- **Precomputed daily into its own table.** Co-occurrence is quadratic in a popular entry's audience,
  and a read path that computed it would get slower exactly on the entry most readers reach.
- **The whole table is replaced inside one transaction**, so a run that dies part-way leaves the
  previous results rather than a site with no recommendations until the next schedule.
- 🔒 **Filtered by the reader at read time.** An entry unpublished since the run never appears because
  somebody once favourited it.
- **An empty list is the answer**, never a fallback to "popular" — a silent substitution makes the
  feature's own coverage unmeasurable, and an editor checking whether recommendations work would be
  shown something that looks like they do.

## T66.4 — Saved searches for visitors (#433)

**Commit:** `2aac9ecc`

🔴 **Re-authorised at execution, always** (D66.4). No permission snapshot, no cached result set. What
is stored is the question; what it may return is decided when it runs, by the reader running it,
then.

**The risk is asymmetric**: a search that shows too little is a disappointment, and one that shows too
much is a disclosure. So a filter that has since been retired or made admin-only **refuses with that
filter's key rather than being dropped** — dropping a clause is precisely how a stored query silently
widens to everything.

> 🔴 This AC is invisible in ordinary testing, and the breakdown said so: a test saves and runs within
> the same second and the world has not moved. These tests move it deliberately — unpublishing and
> retiring things **between** the save and the run — because nothing else examines the claim at all.

- **Its own model, not `SavedView`** (D66.3): that one is an operator's, keyed by an admin resource,
  and one table where `resource` means two things depending on who wrote the row is what leaks the day
  a query forgets to distinguish the two audiences.
- 🔒 **An account is required** (D66.3a), with two independent reasons: a durable identifier for
  somebody not signed in is a tracking surface this product deliberately does not have, and a guest's
  saved list vanishes with their cookies, which reads as a broken feature rather than a privacy
  choice.
- 🔒 **Another visitor gets a 404, not a 403.** The narrowing is in the `WHERE` rather than a check
  afterwards, because "this exists but is not yours" is an enumeration oracle.
- **Structured, never a query string** — a stored query string is a stored parser, re-interpreted by
  whatever the code does today, which is how a saved search silently starts meaning something else.
- **A declared per-user limit**, published in the list response so a client can show it before the
  refusal. Editing an existing search at the limit still works: the ceiling is on how many are kept.

---

## 🔴 What the sabotages found

Every new guard was verified by breaking the code. **Three sabotages passed, and each was a finding
rather than a pass.**

| sabotage                                             | what it exposed                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NOT is_bot` instead of `is_bot = false` in the fold | **Nothing** — and that is the finding. Both are NULL for a NULL verdict, so both exclude it. The comment claiming otherwise was replaced with what the sabotage established, and the spelling that _does_ break it (`IS DISTINCT FROM true`, which admits the NULLs and silently reclassifies every unmeasured read as human) now has the test.                                                                 |
| Running a saved search as the panel (`admin: true`)  | **Nothing today** — every filter in the registry is currently `public: true`, so the admin audience grants nothing extra. The first non-public filter would make it a real hole with no failing test, because the test that would catch it cannot be written before the filter exists. Asserted structurally instead, with comments stripped first — the same trap M65's one-canonical-implementation scan hit. |
| A beacon that could insert its own visit             | Caught only the "no usable figure" guard, not the insert claim — which is enforced by the statement being an `UPDATE`. Recorded rather than papered over.                                                                                                                                                                                                                                                       |

The ones that behaved as expected: an additive depth write (AC 3 fails), no clamp (AC 2 fails), last
claim instead of maximum (AC 4 and 5 fail), a **mean** instead of a completion rate (five tests fail),
incrementing the fold (the re-run test fails), publishing the rate at any N (the low-N tests fail),
the support floor at **1** and again at **4** — one below is the boundary that matters — merging the
three relation verbs, dropping the read-time visibility filter, validating a saved search only at
save, checking the owner after the fetch instead of in the `WHERE`, and dropping the per-user limit.

## Testing & verification

**The ten-command gate: 10 of 10 green**, each command unpiped with its own exit code read.

| command                                                                          | result                                                                  |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| typecheck (four tsconfigs) · lint · build · format:check                         | ✓                                                                       |
| gen:inventory:check · gen:bundles:check · gen:collection:check · gen:index:check | ✓                                                                       |
| spec:diff                                                                        | ✓ — **no breaking changes**, green without `--allow-breaking`           |
| test                                                                             | ✓ — **861 files, 8,884 passed**, 8 skipped, ~14 min at `TEST_WORKERS=4` |

🔴 **The gate found two registries the task suites could not see**, and one of them was a rule this
milestone had not met before: the **survivor-sort totality** check (#697) reached the recommender,
because taking the strongest twenty pairs decides which recommendation a reader is SHOWN and which is
invisible — a tie left to the query plan would also make two runs over identical data store different
tables. `relatedId` joins `TOTAL_COLUMNS` on `versionNumber`'s exact argument. The other was the
export bundle's furnishing factory, owed by any model classified `export: "full"`.

New suites: `reading-depth.test.ts`, `reading-depth-fold.test.ts`, `related-entries.test.ts`,
`saved-searches.test.ts`.

## Migrations & ops

| migration                                | what                                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `20260908180000_entry_visit_depth`       | three columns on `entry_visits`, plus `CHECK`s mirroring the service's clamps                        |
| `20260908190000_entry_visit_daily_depth` | three nullable columns on the daily fold, plus a `CHECK` that completions cannot exceed their sample |
| `20260908200000_entry_related_entries`   | the precomputed pair table, with the **support floor as a `CHECK`**                                  |
| `20260908210000_saved_searches`          | a visitor's kept searches                                                                            |

**New queue:** `related-entries`, daily, `concurrency: 1`. Registered in `queue-names.ts`,
`queues.ts`, `worker.ts` and both entries in `test/helpers/queue-mocks.ts`.

**New report:** `content.reading_depth` (16 → 17 registered reports).

No one-off scripts, no environment variables. Every schema change is additive and defaulted.

## Security 🔒

- **A new unauthenticated write surface**, rate-limited per visitor key with its own declared number
  and registered in the route-managed limiter list. Every value it accepts is clamped.
- **No new identifier anywhere.** The beacon reuses the visit's rotating hash; the recommender stores
  no user ids at all; the saved search requires an account rather than inventing a way to recognise a
  guest.
- **The support floor is enforced in the computation and in the database**, not in the presentation —
  which is what AC 4 of the milestone DoD asks for.
- **Nothing added here stores a per-reader behavioural record beyond the raw visit's own retention.**
  Depth purges with the visit; the completion rate survives.
- Everything new is declared in `personal-data.ts` and `retention/policy.ts` with its reason, and
  `SavedSearch` — a person's standing question about what they want — is exported in **full** and
  **deleted** with the account rather than detached.

## Reviewer guide

**Start here**, in this order:

1. `src/services/content/visit-depth.ts` — the four rules that make an untrusted claim safe to store,
   and the constants with the reason each is where it is.
2. `src/repositories/content/visit.repository.ts` — `recordVisitDepth`'s `GREATEST`, then the fold's
   depth block.
3. `src/services/content/related-entries.service.ts` — the module comment is the argument for the
   floor being a constant, and it is the part most likely to be argued with later.
4. `src/services/content/saved-search.service.ts` — why the validation happens at run and not only at
   save.

## Refs

Closes #427 · Closes #430 · Closes #433

Related: **#757** (route the four operator-configured `fetch` call sites through `safeFetch`) is on
its own branch and is not part of this one.

## Checklist

- [x] All ACs met / DoD passed
- [x] Green gate: ten commands, each unpiped, its own exit code read
- [x] Docs + OpenAPI + endpoint collection regenerated
- [x] Every new guard verified against deliberately broken code
- [x] No AI trace
