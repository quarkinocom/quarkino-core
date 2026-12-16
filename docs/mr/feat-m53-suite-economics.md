# M53 (2 of 2) — Test-suite economics and the developer loop

The second and last merge request of M53. The first one (`feat/m53-harness-correctness`, !117) fixed
what the harness got **wrong**; this one changes what it **costs**, and closes the developer-loop
issues that hang off it.

Read `docs/milestones/M53-test-suite-economics.md` for the breakdown and the decisions.

---

## T53.5 — the reset stops truncating 182 tables to empty ten (#30)

`resetDatabase()` ran `TRUNCATE` over every table in the schema on every `beforeEach`. Profiled,
that was **204 ms of a 224 ms reset** — over 90% — and it was paid in full whether a test wrote to
one table or a hundred.

**The measurement that decided the design.** The obvious answer, and the one the issue text
suggests, is "truncate only the tables that are dirty". Measured, it is nearly worthless:
`TRUNCATE` five tables `CASCADE` still costs **136 ms**, because `CASCADE` drags in the whole
foreign-key closure — 101 tables for `users` alone. `DELETE` over the same set costs **7 ms**,
because it touches only rows that exist. Over 400 consecutive resets the cost does not drift
(first 50: 8.0 ms, last 50: 6.6 ms), so the dead tuples are not outrunning autovacuum.

**Which tables.** The plan asks the DATABASE what holds rows, rather than tracking what the ORM was
told to write. That is what satisfies AC 4 by construction instead of by four special cases: a
`memberships` row written by `users_enrol_in_root_organization` — a trigger no application code
touches — turns up in the probe exactly like any other row. The probe is exact
(`query_to_xml(… LIMIT 1)`), not an estimate; `reltuples` and `pg_stat_user_tables` both lag, and an
estimate here is a leak.

**The order.** `DELETE` needs one and the foreign-key graph is **cyclic** (`entry_blocks →
entry_rows → entry_columns → entry_blocks`, and the same triangle for layout templates). A plain
topological sort drops a cycle's members silently, so the plan orders over the **condensation** of
the graph — strongly connected components by Kosaraju, dependants before dependencies. Inside a
component the order is free only because every intra-cycle edge is `ON DELETE CASCADE`, which is an
assumption about the schema and is therefore asserted rather than trusted.

### What the full suite found, which no unit test could have

The first full-suite run over the new reset went **broadly red** — whole files failing in
`beforeEach` with `stock_movements is append-only: correct it with a compensating movement, never
an edit`.

`TRUNCATE` fires no row-level trigger. `DELETE` fires every one. This schema has **13** user
triggers, not the four the lane documentation names, and **five** of them fire on `DELETE`:

| Trigger                            | Kind    | How the reset answers it                       |
| ---------------------------------- | ------- | ---------------------------------------------- |
| `stock_movements_no_delete`        | refuses | truncated — `APPEND_ONLY`                      |
| `legal_documents_no_delete`        | refuses | truncated — `APPEND_ONLY`                      |
| `legal_document_lines_no_delete`   | refuses | truncated — `APPEND_ONLY`                      |
| `organizations_forbid_root_delete` | refuses | root corrected in place — `CORRECTED_IN_PLACE` |
| `entries_drop_user_relations`      | writes  | only deletes; its table is emptied anyway      |

The three append-only ledgers are **truncated, not exempted** — a ledger row is test state, and
leaving it behind would make every later test in the worker read another test's movements.
`TRUNCATE` is the right instrument there for the same reason it was the wrong one everywhere else:
it bypasses a row-level guard, which is a bug when the guard is a foreign key and the point when the
guard is a business rule about the application rather than about the harness. The tables that must
go in the same statement are **computed** from `pg_constraint`, not listed by hand, and not left to
`CASCADE` — an invisible closure is how the old reset came to truncate 101 tables to empty one.

### Files

- `test/helpers/db-reset-plan.ts` — new. The strategy, the two rejected alternatives and why,
  `CORRECTED_IN_PLACE`, `APPEND_ONLY`, `foreignKeys()`, `catalogue()`, `stronglyConnected()`,
  `deletionOrder()`, `truncateClosure()`.
- `test/helpers/db.ts` — `resetDatabase()` rewired; root organisation upserted rather than created.
- `test/harness/db-reset-plan.test.ts` — new, 15 cases.

### The assumptions, now asserted

Three properties `TRUNCATE` was indifferent to are load-bearing under `DELETE`, so each one is a
test that names the strategy it is holding up:

- **No sequence-backed column.** `TRUNCATE … RESTART IDENTITY` reset sequences whether or not the
  old comment's "all ids are cuid strings" claim held. Under `DELETE` that claim is the only thing
  making the reset correct, and nothing enforced it. Now `information_schema` is asked.
- **The DELETE-firing trigger set is pinned**, with each trigger classified refuses/writes. A new
  one is a red test naming the choice to make, not a reset that fails three weeks later in an
  unrelated file.
- **The truncate closure stays small** (≤ 6). A future foreign key from `users` to a ledger would
  otherwise make the reset quietly slow again.
- **The SCC pass returns its components children-first.** `deletionOrder` walks the condensation
  anyway, and removing that walk leaves every other case green — so the walk is redundant, and the
  property that makes it safe to keep is now observed on a fixture instead of asserted in prose.

## T53.8 — the issue index is Prettier-clean by construction (#126)

`build-index.mjs` wrote `docs/ISSUES.md` in a shape Prettier wanted to rewrite, so `format:check`
went red in merge requests that never touched it, unless somebody remembered
`npx prettier --write`. It bit twice. The output now goes through the **Prettier API** with the
repo's own config (AC 2 — stated: the API, not a shell step a human must remember).

`gen:index:check` matches `gen:inventory:check` and `gen:bundles:check`, runs in **CI shard 1** with
them, and names `npm run gen:index` when it fails. It is **network-free and scoped to formatting,
and says so in what it prints** — AC 6's second option. The staleness question needs the tracker,
and a CI job that goes red when GitLab is unreachable is a job somebody switches off.

The `Last generated:` date is gone (AC 5): a generated file whose bytes change without its inputs
changing cannot be checked for anything, and the date is already in the commit that wrote it.
Unassigned issues are now sorted by the same comparator as a milestone's bucket. Milestone order is
made **explicit as newest-first** — the order the document has always had — rather than reordered;
AC 5 is about bytes not moving on their own, not a licence to reorder a 700-issue document inside a
merge request about formatting.

`docs/ISSUES.md` is regenerated in this commit and joins the generated-artefact class: on a
conflict, take either side and run `npm run gen:index`.

---

## Guards verified by breaking the code

Each break was made against a clean tree on a committed file, and restored in a **separate**
command — `git checkout -- <path>` for source, the inverse DDL for the two database ones.

| Guard                             | The break                                                | What failed                                                                                                    |
| --------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `gen:index:check` — formatting    | appended an unformatted list item to `docs/ISSUES.md`    | `docs/ISSUES.md is not Prettier-clean` + `Regenerate it with: npm run gen:index`, exit 1                       |
| `gen:index:check` — the timestamp | none needed — the committed index still carried one      | `carries a 'Last generated:' date … produce identical bytes`, exit 1                                           |
| no sequence-backed column         | `ALTER TABLE settings ADD COLUMN m53_probe_seq SERIAL`   | `expected [ 'settings.m53_probe_seq' ] to deeply equal []`, with the message naming the strategy               |
| the DELETE-firing trigger set     | `CREATE TRIGGER m53_probe_trg BEFORE DELETE ON settings` | `a trigger fires on DELETE that this reset has not been told about`, listing `settings.m53_probe_trg`          |
| `APPEND_ONLY` covers the ledgers  | removed `stock_movements` from `APPEND_ONLY`             | the reset itself raised `stock_movements is append-only …` from `beforeEach` — the original defect, reproduced |
| the delete order                  | `return out.reverse()` in `deletionOrder`                | `a DELETE in this order fails on a foreign key: addresses is deleted after users, which it references`         |

**One break did not redden, and that is recorded rather than dressed up.** Removing the
`dependants` recursion from `deletionOrder` left the order test green. The reason is that Kosaraju
returns components in topological order of the forward edges, and the forward edge here is
child → parent — so the raw component order is already children-first and the recursion is
redundant. It is kept anyway, with a comment saying so: the alternative is a reset whose
correctness rests on an ordering guarantee of the algorithm that no reader of the function can see.
The order test is a real guard — the reversal break above shows it — it is simply not sensitive to
that particular redundancy.

## The gate

| Command                 | Result                                                        |
| ----------------------- | ------------------------------------------------------------- |
| `typecheck`             | 0                                                             |
| `lint`                  | 0                                                             |
| `format:check`          | 0                                                             |
| `build`                 | 0                                                             |
| `gen:inventory:check`   | 0                                                             |
| `gen:bundles:check`     | 0                                                             |
| `gen:index:check`       | 0                                                             |
| `TEST_WORKERS=5 vitest` | **EXIT=0** — 646 files passed, 6356 passed / 1 skipped (6357) |

**Nothing reddened.** That was the open question: a faster, stricter reset that also fires row-level
triggers the old one never did could plausibly have broken a test that only passed because the
reset was sloppy. The list of those is empty.

Test-count delta against MR 1's gate: 645 → 646 files, 6341 → 6357 tests. The delta is this
merge request's own new cases; no existing test was removed, skipped or weakened.

### The wall-clock number is deliberately NOT reported, and that is the honest answer

MR 1's suite took 653.67 s; this one took 831.02 s. **That comparison is worthless** — M56's lane
was running its own suite concurrently in another worktree, and the machine was at a load average
of 48 on 20 cores while this ran. A slower number under three times the load says nothing about the
reset, and publishing it either way would be publishing noise.

So the claim is made on the instrument that can be controlled. Both strategies were run
**interleaved on one connection**, twelve iterations each, alternating so any drift in machine
conditions lands on both:

| Strategy                            | Median  | Samples                                                    |
| ----------------------------------- | ------- | ---------------------------------------------------------- |
| `TRUNCATE` all 180 tables (the old) | 164.1ms | 162, 165, 160, 160, 164, 162, 161, 161, 168, 176, 174, 166 |
| `DELETE` the dirty set (the new)    | 23.5ms  | 65, 22, 23, 26, 22, 20, 20, 32, 23, 21, 25, 23             |

**7× per reset**, on a fixture that dirties content types, users, entries and settings — and 7.0 ms
on an idle machine with a smaller one. 447 of the 577 test files call `resetDatabase`, nearly all of
them in `beforeEach`, so the saving is paid out a few thousand times per run. A clean wall-clock
comparison needs a quiet machine and is worth taking when one is available; it is not worth
inventing one tonight.

## The cycle guard was stricter than the property it protects (#695)

Found by rehearsing the five-lane merge, which is the only place it could have been found: this
branch has no coupon rulebooks and M55's has no cycle guard, so both lanes were green and the rule
first met the schema it forbade in the merged tree.

M55 adds a genuine cycle — `coupon_rulebook_versions.rulebook_id → coupon_rulebooks` is `CASCADE`
and `NOT NULL`, `coupon_rulebooks.published_version_id → coupon_rulebook_versions` is `SET NULL`
and nullable. That cycle empties perfectly well: delete the versions, the `SET NULL` clears the
rulebook's pointer, the rulebooks go. The guard said it could not be emptied in any order.

**The gap was in `foreignKeys()`, not in the assertion.** It selected `child`, `parent` and
`onDelete` and nothing about nullability, so the guard had no way to tell a clearable `SET NULL`
from a fatal one and refusing both was the only answer available to it. The query now reads
nullability with `bool_and(NOT a.attnotnull)` over `unnest(conkey)` — `bool_and` rather than one
column, because a composite key sets **every** one of its columns to `NULL`, so a single `NOT NULL`
among them makes the edge unclearable.

The loosening is deliberately narrow. `SET NULL` onto a `NOT NULL` column raises at delete time
exactly like `RESTRICT`, so admitting every `SET NULL` — the obvious reading — would trade one wrong
answer for another. Verified against three real database states, built as tables and dropped after:

| database state                                 | guard                                                  |
| ---------------------------------------------- | ------------------------------------------------------ |
| M55's shape — `CASCADE` + nullable `SET NULL`  | accepts                                                |
| the same cycle with `SET NULL` onto `NOT NULL` | refuses: `is ON DELETE n onto a NOT NULL column`       |
| the same cycle with `RESTRICT`                 | refuses: `is ON DELETE r, which a DELETE cannot clear` |

The two refusal cases are also constructed in the test file itself, so the property does not depend
on anybody rebuilding those tables. A guard that stops refusing is easy to make stop refusing
everything.

## Registries touched

- None of the model/permission/i18n registries. `package.json` (two scripts) and `.gitlab-ci.yml`
  (one line in the shard-1 block) are the only shared files.

## Pinned counts changed

- None yet.

## What this merge request deliberately does NOT carry

The rest of M53 — #668, #22, #10, #9 and #12 — is on `feat/m53-developer-loop` and comes as a third
merge request. The split is the whole point of this one: the reset is the instrument every other
lane's tests run through, so it goes in front of them, and a 48-file test refactor riding along
would have made it a slower review for no gain.

`Closes #30 #126`
