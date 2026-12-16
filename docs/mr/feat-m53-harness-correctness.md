# M53, MR 1 — harness correctness

Round 6, lane A, first of two merge requests. **This branch changes the instrument that judges every
other lane's code**, which is why it merges first: a lane that rebases onto a fixed harness is fine,
a lane whose harness moves under it mid-flight is not. Four lanes — M55, M56, M68, M57 — are waiting
on it.

Four issues, one subject: **state that survives a reset, and guards that cannot see what they claim
to.** Each of them currently makes some other test's result mean less than it appears to.

`Closes #684` · `Closes #682` · `Closes #669` · `Closes #680`

Breakdown: [`docs/milestones/M53-test-suite-economics.md`](../milestones/M53-test-suite-economics.md).
MR 2 — suite economics (#30, #668, #22, #126, #12, #10, #9) — follows on its own branch and nothing
depends on it.

## What a reviewer should read first

Three things in this branch are worth more than the diffs that carry them:

1. **#669 does not reproduce, and this says so.** The sabotage passed. Rather than record it as
   verified I went and found the mechanism, and the merge request states plainly that I never saw
   the failure and do not claim to have fixed it. What is fixed is a real asymmetry — a store that
   was entered and never closed.
2. **#680 needed a rule the issue did not ask for.** Teaching the registry to accept a narrowing a
   read _receives_ is only half of it; a caller can hand a read a `ScopedQuery` with no organisation
   in it. That gap is #679 exactly.
3. **The registry had a corpus hole, and a fail-closed registry is the one design that should be
   immune.** It never opened two files at all, and a green that never looked is indistinguishable
   from a green that measured something.

---

## 🔴 Rules this branch adds to every branch in flight

Announced per §1 of the lane contract. Each is a change to what other code may look like, not only
to this branch.

3. **T53.4 — the organisation-scope registry is stricter, in two new ways.** A read that applies a
   received `ScopedQuery` no longer needs an exemption; a `scopedQuery` call that omits the acting
   organisation now fails; the corpus now includes files that read through a transaction client. A
   branch adding a repository read of a scoped model through `context.tx` will meet a rule that did
   not exist.

4. **T53.2 — every mock's call log is cleared before each test.** `clearMocks: true` in
   `vitest.config.ts`. A test that was reading a neighbouring case's enqueue starts failing. The
   full suite says nothing was — see T53.2 below — but a branch in flight is not in that
   measurement.

5. **T53.1 — `resetDatabase()` is stricter.** It now truncates every table in the `public` schema
   except two named exclusions, instead of 132 named tables plus whatever `CASCADE` reached. The
   emptied SET is unchanged today, so nothing should redden from this alone — but a table added by
   a lane in flight with no foreign key is now emptied where it was not.

---

## Running log

### Setup

Worktree `<worktree>`, branch `mhr/milestone-m53-b90198`, branched from
`d9d22a0d`. Its own databases `qc_r6a` / `qc_r6a_test` on `localhost:5435` and its own Redis
container `qc-r6a-redis` on `:6394`. `test/harness/worker-isolation.test.ts` passed 4/4 against
`qc_r6a_test` before any edit — the isolation is proved, not assumed.

**MCP and skills:** the `<old-server-name>` MCP tools loaded via `ToolSearch`. The
`parallel-milestones` skill was read in full.

### Measurement taken before any change — #684's AC 3

Method: read the 132 table names out of `test/helpers/db.ts`, build the FK graph from
`pg_constraint`, and take the fixpoint — `TRUNCATE x CASCADE` also truncates every table holding a
foreign key that **references** `x`, so a table is emptied if it is named or has an FK path to
something named.

```
tables in the public schema   182
named in the truncate         132
reached by CASCADE             48
survive every reset             2   ->  _prisma_migrations, upload_policies
```

Both survivors are deliberate: `_prisma_migrations` must never be truncated, and `upload_policies`
is a documented invariant the helper restores rather than empties. **The leak surface today is
zero**, which reproduces the owner's measurement on the issue and is the answer to AC 3.

---

## Two merge requests

Coordinator decision taken after the breakdown commit and before any feature code, because four
briefed lanes (M55, M56, M68, M57) are idle until this lane's harness changes land.

- **MR 1 — harness correctness:** T53.1–T53.4 (#684, #682, #669, #680). What the other lanes stand
  on.
- **MR 2 — suite economics:** T53.5–T53.11 (#30, #668, #22, #126, #12, #10, #9). Nothing depends on
  it.

The branch is ordered so MR 1's commits come first with nothing from MR 2 interleaved.

---

## Tasks

_(one entry per commit, written in the same commit as the work)_

### T53.0 — breakdown and running report

- Commit `94a32d32`.
- Registries touched: none. Pinned counts changed: none.

### T53.1 — the truncate list is derived (#684)

- Commit: _this one_.
- **Registry touched: `test/helpers/db.ts`** — the shared reset every integration test runs in
  `beforeEach`. Announced above as a rule this branch adds.
- Pinned counts changed: none. (`systemPolicies().length` is used rather than a literal, matching
  the precedent M42 set.)
- Acceptance criteria: 1 ✔, 2 ✔, 3 ✔ (the finding is "none beyond the two documented exclusions"),
  4 ✔ (numbers below), 5 ✔, 6 ✔, 7 ✔.

**What changed.** `resetDatabase()` built its `TRUNCATE` from a hand-written list of 132 table
names. It now reads `pg_class` for every ordinary table in the `public` schema and truncates all of
them except the two in `NEVER_TRUNCATED`, which is the only hand-written part left and carries a
written reason per entry.

The catalogue, not the Prisma DMMF, because the catalogue is what `TRUNCATE` addresses — it also
covers a table that exists with no model behind it, which is precisely the case a schema-only
derivation would miss. `test/harness/database-reset.test.ts` cross-checks the derivation against
`prisma/schema.prisma`'s `@@map`s, a genuinely different source of truth, so a derivation that
quietly stopped matching (wrong `relkind`, wrong schema, an exclusion added by accident) fails
rather than passing against itself.

**Not cached.** A cached list is a claim about the schema one step removed, and the point of #684 is
that the reset must be right about a table nobody told it about. The cost is one index scan per
reset — measured below.

**No-op guard.** A derivation matching nothing would truncate nothing and report a green reset. It
throws instead.

**Sabotage — the failure shown before the fix, per the round's own DoD line.** Committed first, then
`truncatedTableNames()` was replaced with the pre-fix hand-written list of 132 names and the file
run again. The patch script asserted it had changed something (`assert s != old`); it reported
`sabotage applied; file changed by 1557 chars`, and `sha256sum -c` confirmed the file differed.

```
× empties a table with no foreign key, with no edit to any helper
  AssertionError: "m53_orphan_probe" has no foreign key, so nothing names it and nothing
  cascades to it. A reset that misses it is the defect #684 describes.: expected 1 to be +0
× truncates every table the SCHEMA declares, or excludes it on purpose
  Tests  2 failed | 7 passed (9)
```

Restored with `git checkout -- test/helpers/db.ts` from a clean tree, verified `sha256sum -c … OK`
and `grep -c SABOTAGE → 0`.

**AC 4 — reset time, 30 resets per run, two runs each side.**

|                                       | mean                | median              | p90                 |
| ------------------------------------- | ------------------- | ------------------- | ------------------- |
| hand-written list (sabotaged back in) | 223.6 ms · 216.3 ms | 221.9 ms · 216.8 ms | 235.9 ms · 223.6 ms |
| derived from the catalogue            | 219.5 ms · 218.5 ms | 219.8 ms · 218.5 ms | 224.1 ms · 223.4 ms |

The two distributions overlap; the added catalogue read is not measurable beside the `TRUNCATE` it
feeds. The truncated SET is identical either way — 180 tables — so this was expected, and it is
worth stating that the measurement was taken rather than assumed.

### T53.2 — a queue-mock reset a file cannot forget (#682)

- Commit: _this one_.
- **Registry touched: `vitest.config.ts`.** Announced above.
- Pinned counts changed: none.
- Acceptance criteria: 1 ✔, 2 ✔, 3 ✔, 4 ✔ (the answer is zero — below), 5 ✔.

**Where the fix went, and why not where the AC said.** The issue asked for a reset in the shared
queue-mock helper. **23 test files use that helper; 324 mock a queue.** A fix in the helper would
have left three hundred files with the defect and a passing test saying it was closed. So the reset
is `clearMocks: true` in `vitest.config.ts` — a global `beforeEach` no file can opt out of by
omission, which is the property AC 3 is actually asking for.

`clearMocks`, not `mockReset`: it empties `mock.calls` and leaves implementations alone, so a
`mockResolvedValue` set at module scope or in a `beforeAll` still stands. Covered by its own case in
`test/harness/mock-isolation.test.ts`.

**AC 1 — the sweep, by measurement rather than by reading 332 files.** Of the files that mock
`queues.js` or `notify.js`:

|                                                           | files |
| --------------------------------------------------------- | ----- |
| mock a queue or the notifier                              | 332   |
| never assert on the double, so cannot be affected         | 271   |
| assert on it **and** clear it per case                    | 60    |
| assert on it and clear it inline inside their single case | 1     |
| assert on it and never clear it                           | **0** |

**AC 2 — the assertion shown to be reading its neighbours.** `test/integration/report-jobs.test.ts`
clears `reportRunQueue.add` in its own `beforeEach`. Removed that one line — which is exactly the
state `admin-notification-templates.test.ts` was in when M51 found it — and turned `clearMocks` off,
to reproduce the pre-fix world:

```
× AC2: two identical concurrent requests produce ONE job, and both are served
    expected "vi.fn()" to be called 1 times, but got 2 times
× AC5: a light report still runs inline — the handle is not imposed on everything
    expected "vi.fn()" to not be called at all, but actually been called 4 times
  Tests  4 failed | 4 passed (8)
```

AC5's negative assertion was reading **four** enqueues from three earlier cases. Then `clearMocks`
back on, with the file's own clear still deleted: `Tests 8 passed (8)`. That is AC 3 demonstrated as
well as AC 2 — the file that forgets is covered anyway. Restored with `git checkout --` and verified
by `sha256sum -c`.

**AC 4 — what changed behaviour: nothing.** Full suite with the global clear in place:
`Test Files 634 passed (634)`, `Tests 6173 passed | 1 skipped (6174)`, `EXIT=0`, 592.6 s at
`TEST_WORKERS=5`. No test was passing because of a leaked mock. That is a real result and worth
stating plainly rather than leaving as an absence — the same shape as #684's "the leak surface is
zero".

**Sabotage.** `clearMocks: false` turns the guard red:
`expected "vi.fn()" to not be called at all, but actually been called 1 times`, and the
implementation case fails beside it. Restored and confirmed by grep.

### T53.3 — the request context is closed as well as opened (#669)

- Commit: _this one_.
- Registry touched: `src/app.ts` (one hook), `src/lib/request-context.ts` (one new export;
  `beginRequestContext` untouched, per AC 3).
- Pinned counts changed: none.
- Acceptance criteria: 1 ✔, 2 ✔, 3 ✔, 4 ✔, 5 ✔, 6 ✔ — with the caveat below, which changes what
  AC 2 is worth.

**⚠️ The reported failure does not reproduce on this tree, and the fix is not currently
load-bearing. Read this before treating #669 as closed.**

`timeline.test.ts`, `src/lib/request-context.ts` and `src/app.ts` are **byte-identical** to
`7ad0a809`, the commit the issue says the failure was reproduced at
(`git log 7ad0a809..HEAD -- <those three>` is empty). The file passes alone (15/15), passes three
separate `--sequence.shuffle` runs (15/15 each), and passed inside a full 634-file run.

Then the sabotage said the same thing from the other side. With the `onResponse` hook removed:

```
× registers both halves as hooks, so the context is closed as well as opened
  Tests  1 failed | 21 passed (22)
```

**Only the structural check failed.** Every behavioural assertion — including
`leaves no actor visible to the test body afterwards` — passed **with the fix removed**. Per the
lane contract that is a finding, not a pass, so I went and found the mechanism rather than recording
it as verified.

**Why it does not leak.** `enterWith` leaks to the caller only when it is reached with **no
intervening `await`** from the caller's own frame. Four isolated probes, one process each so an
earlier case cannot pollute a later one:

| the callee…                      | actor visible to the caller afterwards |
| -------------------------------- | -------------------------------------- |
| calls `enterWith` synchronously  | **`admin`** — leaks                    |
| `await`s once before `enterWith` | `undefined`                            |
| `await`s a `setImmediate` first  | `undefined`                            |
| `await`s a `nextTick` first      | `undefined`                            |

`app.inject` crosses at least one async boundary before Fastify's first `onRequest` hook runs, so it
lands in the second row. (My first probe put all four cases in one process and reported that every
shape leaked — the synchronous case had already entered a store that the rest then read. The
per-process runs above are the correct method; recording the wrong one as well, because it produced
a plausible answer.)

**So what is shipped, and why.** `beginRequestContext()` enters a store and **nothing closed it** —
a real asymmetry whichever way the async boundaries fall. `endRequestContext()` closes it on
`onResponse`, and the property is now asserted directly instead of resting on where the awaits
happen to be. It deliberately does not reach backwards: work detached inside the handler captured
its context when it was created and keeps it, so an audit row written by a fire-and-forget
continuation still names the operator who caused it. Only executions created after `onResponse` see
the empty store, and after the response there is no request left to be answerable to.

**What I could not verify, stated as unverified:** that this fixes the failure #669 reports. I never
saw that failure. What is verified is the property AC 2 names, asserted directly, with the premise
(`the actor IS set during the request`) asserted first so the assertion cannot pass vacuously.

**AC 4 — the sweep.** `enterWith` occurs **once** in the whole tree, in `beginRequestContext`.
Pinned by a structural test, so a second one has to declare itself.

### T53.4 — a narrowing the registry receives, and one it builds (#680)

- Commit `235c64d7`.
- **Registry touched: `test/endpoint/_meta/organization-scope-reads.test.ts`** — a fail-closed
  registry every lane's repository reads must satisfy. Announced above.
- **Exemption count: 150 → 148.** Six deleted, four added. Pinned counts otherwise unchanged.
- Acceptance criteria: 1 ✔, 2 ✔, 3 ✔, 4 ✔, 5 ✔, 6 ✔.

**Rule A — the narrowing that arrives as a parameter.** `scopedQuery` folds the organisation
predicate into what it returns, so a caller that spreads `params.scope.where` is fully narrowed
without ever naming `whereForOrg`. `listEntries` is that shape and cannot be made to match — it
serves the public storefront read as well as the admin list. The predicate now accepts the value in
the positions where it actually **builds the query**: spread into a `where`, assigned as one, handed
to the function that builds one, interpolated into raw SQL. Line by line, not over the block: over a
block `\([^()]*` reaches a mention twenty lines above and the rule widens back into "mentions an
organisation somewhere".

**Rule B, and rule A is not safe without it.** This is the part the issue did not ask for. A caller
can hand a read a `ScopedQuery` with **no organisation in it**; the read still applies it, still
looks narrowed, and still returns every tenant's rows. That is #679 exactly — five arguments, and an
omitted sixth that `scopedQuery` reads as a **declaration** that the caller reads every organisation.
A registry carrying only rule A would have passed the leak it exists to catch. So every
`scopedQuery` call site must pass the acting organisation: **seven sites, seven pass** (the seventh
became correct when M49 merged; see the note below).

Arguments are counted by walking balanced parentheses and skipping string literals, **not** by
counting commas: prettier writes a trailing comma on every multi-line call here, so `commas + 1`
reports seven for six and waves a five-argument call through. Two fixtures pin it.

**The corpus hole, which was worse than a stale exemption.** The scan skipped a file unless it
contained the literal `prisma.`. Two files read through a **transaction client** instead, so
**seven reads of two scoped models were outside the corpus entirely** — and a rule that never opens
a file reports nothing about it while its green looks identical. Each of the seven is now declared:

| read                                      | why it must see every organisation                                                                                                                                                                              |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prices.import.ts → findPrice`            | reads by slug across the instance and then **compares** — `out_of_scope`, which the engine refuses. A narrowed read would report the reference missing, and an importer that cannot find a product creates one. |
| `prices.import.ts → validatePriceRow`     | the column-level existence checks behind that decision                                                                                                                                                          |
| `prices.import.ts → pricesImport.apply`   | the create path, reached only after `findPrice` compared the same slug in the same transaction                                                                                                                  |
| `invalidation.ts → reportsChangedForUnit` | reads one unit by primary key to learn **which** organisation's report cache to bump; narrowing it would serve a stale figure after a cross-organisation stock move                                             |

One consequence is recorded rather than left implicit: because an out-of-scope row is **refused and
reported** rather than skipped, an operator can tell "this reference belongs to somebody else" from
"this reference does not exist". That is inherent in the refuse-and-report design T42.2 chose and
which the message catalogue already documents; it discloses the existence of a slug the operator
typed and nothing about the record behind it.

**AC 4 as a ratchet, not a claim.** "Every exemption was re-read" is unverifiable and unrepeatable.
Instead an exemption over a read that is **already narrowed** now fails. It found five — all M42
exporters that spread `context.scope.where` and could never have named the helper — and they are
deleted along with `listEntries`'s.

**Sabotages, both against a clean tree, both restored with `git checkout --` and verified by
`sha256sum -c`:**

```
AC5 — sixth argument removed from content-entry-admin.controller.ts
  × every scopedQuery call passes the acting organisation
    src/controllers/content/content-entry-admin.controller.ts → getEntries  (5 arguments)

rule A — listEntries stops spreading params.scope.where
  × every read of a scoped model narrows by organisation, or says why not
    src/repositories/content/entry.repository.ts → listEntries  [Entry]
```

Both patch scripts asserted their target existed before writing (`assert old in s`,
`assert s.count(old) == 1`), so an edit that never applied could not report as a pass.

**The corpus is now asserted, not only the verdicts.** A fail-closed registry has two ways to fail
open and only one is catchable by sabotage: it can examine a thing and reach the wrong verdict, or it
can **never examine the thing at all** — and nothing catches the second, because there is no verdict
to be wrong. Narrowing the filter back to `prisma.` proves it:

```
× reads the files it claims to, so a green cannot mean 'never looked'
    expected [ …(68) ] to include 'src/services/import/definitions/prices.import.ts'
✓ every read of a scoped model narrows by organisation, or says why not   <- still green
  Tests  2 failed | 16 passed (18)
```

**The verdict test stays green while seven reads vanish from the corpus.** That is the whole shape.
The rule now pins its corpus at 68 files and names the two the substring filter used to miss.

**A finding worth its own line: #679 was NOT fixed on `main` when this task started.** #680's body
says "the exemption's text is now corrected and #679 is fixed"; `origin/main` at `0c6d539d` still
had the five-argument call, and following the chain — `listEntriesForAdmin` passes `scope` through,
`listEntries` spreads it, `whereFor(viewer)` narrows only by `visibleToRoleIds` — there was no
organisation predicate anywhere in it. The fix was on M49's unmerged branch. Raised with the
coordinator, who sequenced M49's merge ahead of this branch rather than have this one carry a dated
exemption over a live leak.

---

---

## MR 1 — the gate

Rebased onto `main` at `9457edd5`. `prisma generate` + `migrate deploy` re-run after the rebase,
before anything was concluded about this branch's own code.

```
TYPECHECK=0    LINT=0    FORMAT=0    BUILD=0    INVENTORY=0    BUNDLES=0
TEST_WORKERS=5 npx vitest run      EXIT=0
  Test Files  645 passed (645)
  Tests  6340 passed | 1 skipped (6341)
  Duration  653.67s
```

Every command unpiped, each exit code read on its own line. No `Unhandled` in the log.

**Test delta.** The run on this branch's base was 634 files / 6174 tests; this branch is 645 / 6341.
The base moved under it during the round (M49 merged mid-task), so the honest attribution is the
four files this branch adds — `database-reset`, `mock-isolation`, `request-context-isolation` and
the fixtures — plus the cases added to `organization-scope-reads`.

---

## What is left

MR 1 is complete. T53.5–T53.11 for MR 2.
