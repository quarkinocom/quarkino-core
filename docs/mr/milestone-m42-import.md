# M42 — Import engine (second half)

The import half of M42, following the export half merged as !108. One merge
request, opened when the eight issues below are done.

> **Running report.** Written with every commit, not at the end. It is the merge
> request description and the working memory that survives a compaction.

## Summary

An operator can now put a spreadsheet into the back office and know what it will
do **before** it does it. The engine parses defensively, previews inside a
transaction that is always rolled back, applies in one of two explicitly chosen
failure modes, reports every failed row in a file the operator can correct and
re-upload, and records what it touched — for every model, not only the eight that
carry a history.

The precedent this replaces writes each row as it reads it, so the only way to
learn what a file does is to run it against production data; and it silently
skips a row the operator may not write, reporting a successful import that did
less than it said. Both are fixed here and both fixes are sabotage-verified.

The first real importer ships with it: prices, round-tripping losslessly through
the actual export engine.

### 🔎 Read this before the AC tables

Three decisions taken during this milestone **supersede an acceptance criterion's
wording while meeting its purpose**. A reviewer matching words against the
breakdown will read all three as unmet. They are not, and each has the reasoning
written where it applies:

| Decision  | The AC whose wording it supersedes                     | What holds instead                                                                                   |
| --------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| **D42.6** | T42.2f AC4 — "the formula guard is applied on ingest"  | The guard is **reversible**: egress neutralises, ingest deneutralises, so a round trip is lossless   |
| **D42.7** | T42.2b — one file, one token per job                   | An import job has **two** files; the input gets its own columns and the preview nonce its own column |
| **D42.8** | T42.2e AC1 — "the change history records every import" | Attribution is the **ledger**, which covers every model; **history** is the eight that opted in      |

One acceptance criterion is genuinely **not met** and is delivered as such rather
than approximated: **T42.3d AC6**, split out as #673.

## Scope

| Issue | Task   | What                                         | State |
| ----- | ------ | -------------------------------------------- | ----- |
| #662  | —      | `markTransferRunning`'s concurrency guard    | ✅    |
| #360  | T42.2a | Importer contract and defensive parsing      | ✅    |
| #361  | T42.2b | The preview phase                            | ✅    |
| #362  | T42.2c | Apply phase and the failure policy           | ✅    |
| #363  | T42.2d | Per-row failures and the correctable report  | ✅    |
| #364  | T42.2e | Change history and the touched-record ledger | ✅    |
| #365  | T42.2f | Hostile-file handling                        | ✅    |
| #369  | T42.3d | The price importer                           | ✅    |

Epics #86 (T42.2) and #87 (T42.3) close with this MR. #85 closed with !108.
#351 stays open by design — an owner gate, not engineering.

Branch: `milestone-m42-import`, from `be0434d7`.
Bundle block: **111–114**, reserved for this half on main.

## Commits

### `37894fb8` — #662, the redelivery claim

`test/integration/transfer-job-claim.test.ts`, 5 tests. No source change: the
guard was correct and untested.

**Verified by breaking it.** Dropped `status: "QUEUED"` from the WHERE in
`markTransferRunning`, leaving `where: { id }`. Three of five tests failed:

- `expected [ true, true ] to have a length of 1 but got 2`
- `expected [ true, true, true, true, true, …(3) ] to have a length of 1 but got 8`
- `RUNNING: expected true to be false`

Restored with `git checkout --`, re-run green.

**Why it races the repository call rather than two `runExport()`s.** Both calls
reach the conditional update _by construction_, so the winner is decided by the
WHERE and not by scheduling. That is what makes it independent of machine load:
serialise the two calls completely and the guard still has to work. Racing two
`runExport()` calls instead would have the second short-circuit before reaching
the claim, passing for an unconditional update — the M48 T48.3b failure.

**Incidental finding, no action needed.** The first draft set `PREVIEWED` on an
EXPORT job and the database refused it: CHECK constraint
`transfer_jobs_previewed_is_import_only`, added in T42.1a, demonstrating itself.
The test now builds an IMPORT job for that state and says why.

### `4066a555` — #360 / T42.2a, contract and defensive parsing

New: `src/lib/spreadsheet/{zip,xlsx,csv}-reader.ts`, `src/services/import/{types,define,registry,coerce,parse-file}.ts`, the `transfer.import.*` message keys in en and fa, and two binary fixtures. **124 tests across 6 files**, all new.

**AC1 is structural, not asserted.** An importer names an `exporterKey` and INHERITS that exporter's columns whole. There is no second list to compare, so a round trip cannot silently break — the same move `ExportColumn` makes by having no `personal` field. What the importer declares is what derivation cannot know: `readOnly`, the match rule, and `apply`.

Two guards fall out of that and both catch silent failures:

- A **computed** exporter column must be marked read-only, or boot fails. Otherwise an import accepts a lifetime order total, has nowhere to put it, and drops the operator's edit while reporting success — which every "do the columns agree" test would pass.
- A **stale** read-only entry naming a dropped column fails too.

**AC4's header rule**, stated in `parse-file.ts` and asserted per case: missing writable column → refuse before row 1; missing MATCH column → refuse (every row would create a duplicate); missing read-only column → fine; extra column → **ignored AND named**; duplicate header → refuse. The extra-column asymmetry is deliberate: refusing breaks T42.2d's correct-and-re-upload cycle over a column nobody reads, and ignoring silently is indistinguishable from a misspelled header.

**The real-file finding.** Fixtures are written by **openpyxl and LibreOffice**, not by our own writer. LibreOffice writes `General` as a _custom_ number format (`numFmtId="164"`), which my classifier had no case for — so every plain number in a file Calc saved read as `unknown`, and **every money column in every LibreOffice file would have been refused**. Found by the fixture, not by review.

**Verified by breaking it:** removed the `General`/`@` case; **only the LibreOffice assertion failed, openpyxl passed** — which is the argument for real fixtures demonstrated rather than claimed. Also verified the ZIP ratio guard (default bound refuses a 1028:1 archive; raising the bound to 5000 reads the same archive fine, so the refusal is the ratio and not an unreadable file).

⚠️ **`git checkout --` does NOT restore an untracked file.** The sabotage above survived the "restore" silently and I only caught it by grepping afterwards. The standing rule assumes a tracked file. Commit first, or verify the restore.

**The three bound refusals** (`unknown number format on a date cell`, `1904 date system`, `money from the raw `<v>` only`) are implemented and each has a test. Serial 60 — Lotus's phantom 29 Feb 1900 — is refused rather than resolved to either neighbour.

**D42.6 in code:** `coerce.ts` DENEUTRALISES on ingest and neutralises nothing. Comment beside it records that a reviewer matching AC4's words will read it as unmet, and why the purpose is met in full.

Gate layer run directly: model gates 10 files / 138 tests, endpoint `_meta` 17 files / 101 tests, both green.

### `61f55803` — #361 / T42.2b, the preview phase

New: `src/services/import/preview.ts`, `test/helpers/db-snapshot.ts`, `test/integration/import-preview.test.ts` (11 tests), migration `20260901180000_transfer_import_columns`.

**"Writes nothing" is a property of the code, not of a test.** The whole preview runs in a transaction that is ALWAYS rolled back. Careful code stays careful until somebody adds a helper; a rollback stays correct without anybody remembering it exists. The definition's own match rule and validators run inside it, which is where the accident the breakdown names actually happens.

**The AC1 instrument is `count(*)` AND `sum(xmin)` per table, across every user table.** xmin is the transaction that last wrote each row, so it moves on any INSERT or UPDATE. A row count cannot see an upsert that updated an existing row — the exact failure that defeated this assertion twice before in this project.

**Verified by breaking it**, and the sabotage was deliberately an UPDATE rather than an insert, because an insert would fail a counting assertion too and prove nothing about the new instrument. Replaced the rollback with a commit; the failure was:

```
content_types: 2 rows UPDATED in place (xmin moved)
```

Two rows before, two rows after — **a counting instrument would have reported no change**. That single line is the proof of both claims: the rollback is load-bearing, and the instrument is strictly better than the one it replaces. Restored by hand (untracked file — see the note above) and re-verified green.

**Schema (D42.7).** `inputObjectKey` / `inputSizeBytes` / `inputFileName` / `inputPurgedAt` for the upload; the existing output columns carry the failure report. `previewTokenHash` (`@unique`) + `previewExpiresAt` + `previewSummary` for the nonce — a separate column from `tokenHash`, because that one is a bearer credential and is unique table-wide, so overloading it would make two concepts COLLIDE rather than merely blur.

**Order of checks in `checkPreview` is deliberate**: a wrong token reports "wrong token" even when the preview has also expired. Reporting "expired" to somebody holding the wrong token tells them their token was right, which is a fact about a secret they do not hold.

**AC5 is partially here.** The stored summary is immutable and carries its own expiry, both asserted. The other half — that an apply RE-DECIDES per row rather than trusting stale counts — belongs to T42.2c's apply path and is asserted there, not here.

### `2b428625` — #362 / T42.2c, apply and the failure policy

New: `src/services/import/apply.ts`, `test/integration/import-apply.test.ts` (10 tests). Contract change in `types.ts` (below).

**A CONTRACT CHANGE THAT AC5 FORCED.** `MatchRule.find` used to return `{ id } | null`, and that shape has a silent, dangerous failure: a match rule runs inside the operator's scope, so a row naming a record that EXISTS but belongs to another organisation comes back "not found" — and the importer CREATES A SECOND RECORD. The operator sees a successful import that quietly forked somebody else's data. That is the precedent's documented bug, and it cannot be fixed in the engine, because only the definition knows how to look without the narrowing.

So `find` now returns `MatchResult` — `matched` | `none` | `out_of_scope`. The type forces the question and there is no way to express "I did not check". The change caught every stale call site at compile time, which is what a type change is for.

**The batching/boundary interaction, decided rather than discovered:**

- **All-or-nothing is ONE transaction for the whole run.** A boundary that opened partway would make "no row is applied" false in exactly the case it is claimed for. The cost is bounded rather than hidden: the mode REFUSES a file past `ALL_OR_NOTHING_MAX_ROWS` (20,000) and says to use best-effort. A refusal an operator can act on beats a transaction that times out at row 40,000.
- **Best-effort gives each ROW its own transaction, not each batch.** A batch that rolls back on one bad row and retries row-by-row can apply a row TWICE — once in the failed attempt, once in the retry — and AC2 asks the counts reconcile exactly. Per-row isolation is slower and is the only shape where that is true by construction.

**Verified by breaking it — narrowing the boundary, not removing it,** because a missing transaction is nobody's bug and a boundary that opens after the first write is everybody's. Made all-or-nothing commit per row. Three tests failed, in two distinct shapes:

```
content_types: 2 rows → 3 rows                        (a create committed)
content_types: 2 rows UPDATED in place (xmin moved)   (an update committed)
```

**Two of the three failures were the UPDATE shape, which a counting instrument cannot see.** So this sabotage independently re-proved the xmin snapshot: with a count-only assertion, only one of three tests would have caught the narrowed boundary. Restored by hand, re-verified green.

**AC6 is met in a weaker sense than the export's, and I would rather say so.** The write side batches and progress is bounded (asserted by COUNTING progress calls, not by watching the number move). But the file is parsed whole before the first row applies — a spreadsheet is a ZIP of XML and a CSV needs its quoting resolved, so neither can be streamed the way a query can. Memory is bounded by the FILE bound, not by streaming. The module header says this plainly.

**AC5 has its own named test** and asserts both wrong answers are absent: `counts.skipped` is 0 (not skipped) and `findFirst({ key: "gamma" })` is null (not created).

**AC4 resume** advances `appliedThroughRow` only on rows that COMMITTED, so an interrupted run resumes at the first row whose transaction did not complete.

## Registries and pinned counts

- `src/i18n/messages/{en,fa}/transfer.ts` — extended (existing M42 domain file, not a new one). Parity test green.
- No new Prisma model yet, so `scoped-tables.ts`, `personal-data.ts` and `retention/policy.ts` are untouched. The `TransferJob` input columns land with T42.2b.
- No new endpoint yet, so no bundle-map change. 111–114 still reserved.
- `prisma/schema.prisma` + migration `20260901180000_transfer_import_columns` — additive only, seven nullable columns and one unique index. SQL read before committing.
- No pinned count changed.

## Decisions carried in from the coordinator

- **D42.5 stands and shapes this half**: generated output is an object key on
  the job, never an `Asset`. The failure report of T42.2d is generated output
  and follows the same rule.
- **The `error` field rule inverts for imports.** An export job's error must
  never echo exported data. The import failure report _must_ echo the
  operator's offending value — they supplied it, and a report that will not say
  which value failed cannot be corrected. Both rules get a comment beside them.
- **The reader refuses rather than guesses**: an unknown number-format code on a
  date cell, the 1904 date system, and money read from anything but the raw cell
  value are keyed refusals.
- **T42.2b AC1's "preview writes nothing" must itself be sabotage-verified**, and
  a global row-count is the wrong instrument. Four triggers write invisibly:
  `users_enrol_in_root_organization` (writes a membership row),
  `entries_search_vector_trg`, `terms_search_vector_trg`,
  `organizations_forbid_root_delete`.

## T42.2d — Per-row failures and the correctable report (#363)

`src/services/import/failure-report.ts`, `TransferRowError` + migration
`20260901460000_transfer_row_errors`, `test/integration/import-failure-report.test.ts`
(17 tests).

**The report IS the operator's file, not a log of what went wrong.** Their header,
their rows, their cell text — plus one column. That is what makes "fix eleven rows"
possible instead of "fix the file", and it forces three rules:

- The header comes from the UPLOAD, never from the importer's columns. The two differ
  the moment an operator adds a column of their own or omits a read-only one, so
  `ParsedFile` now carries `headerLabels` and `ParsedRow` carries `raw`.
- The cells are the operator's own text, untyped. Re-rendering the values that
  _did_ parse would quietly rewrite their dates and numbers into our spelling, and a
  value that FAILED to parse has no parsed form at all.
- The added column must be one the importer will ignore. See below — this is the one
  place a naming collision is a data-corruption vector rather than an untidiness.

**One record per failed ROW, not per bad cell.** The AC names "column, value and
reason" in the singular, which reads like a record per cell; it is stored per row with
the cells in an `errors` array. A row is what the operator corrects and what the report
writes; a per-cell table would duplicate `original_row` on every bad cell, so one
systematically wrong column in a wide file stores the whole file several times. Nothing
is lost — every column, value and reason is still there.

**Reasons are stored as KEYS and rendered at read time (AC3).** A stored sentence is
frozen in whatever language the run happened to have, which need not be the language of
whoever reads the report a day later. Asserted by rendering one stored failure in both
`en` and `fa` and checking the offending value survives translation — it is data, not
copy.

**`storeRowFailures` is called after the run, never inside it.** The deciding reason is
not efficiency: a per-row write inside the apply loop would land inside all-or-nothing's
transaction and be rolled back with everything else, and the failures of a run that
applied NOTHING are the ones the operator needs most. There is a named test for it.

### Verified by breaking it — three sabotages, three different lessons

| Sabotage                                                           | What failed                                                                                            | What it proved                                                                                                                                                               |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rebuild the header from `importer.columns` instead of the upload's | 2 tests: the header test and **AC5**                                                                   | The round trip did **not** catch it — that file's header happened to be in the importer's own order. The reordered-header-with-an-extra-column test is what earns its place. |
| Name the reason column after a real column (`"Name"`)              | 4 tests, incl. the AC2 round trip, with `ImportFileError: transfer.import.file.duplicate_column: name` | The predicted damage exactly: the report becomes **un-re-uploadable**, whole file refused. Not a style guard.                                                                |
| Apply the bound to `failedCount` as well as to the stored detail   | 1 test: `expected 1000 to be 1025`                                                                     | The bound is on the DETAIL. A bounded count would understate how much went wrong.                                                                                            |

The first of those is the useful one to record: a passing round-trip test is weaker
evidence than it looks, because a header substitution survives it whenever the
operator's column order matches the importer's.

**The fail-closed registries proved themselves without being asked.** Adding
`TransferRowError` to the schema before classifying it failed
`personal-data.test.ts`, `scoped-tables.test.ts` and `retention-policy.test.ts`,
each naming the model. That is the observed behaviour, not an assumption.

### AC coverage

| AC                                                                          | State                                                                                                                                               |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — number, column, value, keyed reason recorded                            | met; plus every bad cell of a row, not only the first                                                                                               |
| 2 — report re-uploadable after correction, asserted by doing it             | met; a genuine download → edit one cell → re-upload → applies cycle                                                                                 |
| 3 — reasons render in the reader's language                                 | met, `en` and `fa` from one stored failure                                                                                                          |
| 4 — stored errors bounded, behaviour past the bound documented and reported | met; `MAX_STORED_ROW_ERRORS = 1000`, `rowErrorsTruncated`, and a notice line **in the reason column** so the next upload does not have to refuse it |
| 5 — no data the operator did not supply                                     | met; asserted twice, once by set-membership over the upload and once by deleting every referenced record and rebuilding the report unchanged        |

**The download ENDPOINT is not in this commit.** No import routes exist yet; the whole
import surface lands together on bundle 111–114 with the OpenAPI entry. This task
delivers the generation and the storage; wiring is the surface task's.

## Registries and pinned counts — T42.2d

- **New model `TransferRowError`.** `scoped-tables.ts` → `scoped("TransferJob")`.
  `personal-data.ts` → personal, linked through its parent, `export: "none"`,
  `erase: "delete"`. `retention/policy.ts` → **purgeable at 7 days**, and a new
  `PURGE_JOBS` entry `transfer_row_errors` on `export_file_retention_days`.
- **Why purgeable where its parent job is retained** — `originalRow` holds a line of
  whatever was uploaded, so a customer import puts **third parties'** names and
  addresses in that table: people who are not the operator and whom nothing in the
  erasure graph can reach. D42.7 already purges the input FILE at seven days, and
  keeping the distilled copy after deleting the original is exactly the second copy
  nobody is watching that D42.3 exists to prevent. The job row still survives as the
  Art. 30 fact.
- The purge job repeats the setting key as a literal rather than importing
  `FILE_TTL_SETTING_KEY`, which would pull the transfer queue and the storage client
  into the retention registry's module-eval path — a cycle that resolves as
  `undefined` is a purge job with no window. `retention-registry.test.ts` pins the two
  as equal; sabotaged and watched fail.
- `src/i18n/messages/{en,fa}/transfer.ts` extended. Parity green.
- No pinned count changed. No new endpoint, so no bundle change; 111–114 still reserved.

## Defects found that are not mine

- **#670 — `main` was red.** !110 added the single-brace placeholder rule and its guard
  test; !112 added `report_schedule.*` messages in the retired `{{param}}` dialect.
  Neither lane was wrong locally. It is a rendering bug and not only a style one:
  `interpolate` substitutes `/\{(\w+)\}/g`, so `{{schedule}}` matches the inner
  `{schedule}` and leaves the outer braces around the id. Reported with the
  reproduction; **the coordinator fixed it on `main` directly** so the branch would not
  stay red for hours, and this branch carries no version of it.

## T42.2e — Change history and the touched-record ledger (#364)

`src/services/import/ledger.ts`, `TransferTouchedRecord` + migration
`20260902100000_transfer_touched_records`, the first import route, and
`test/integration/import-ledger.test.ts` (10) + `test/endpoint/admin/imports.test.ts` (5).

### ⚠️ AC1 is met in purpose and NOT in wording — recorded as **D42.8**

AC1 asks that "every affected record has a change-history entry". History tracking is
**opt-in** and eight models carry it (D37.1). Most importable models do not, and making
them tracked to satisfy the sentence would reverse that decision by the back door — the
largest table in the system would grow by whatever anybody chose to import, which is the
outcome opt-in tracking exists to prevent.

So there are two records answering different questions, and both are asserted:

|                       | tracked model                                | untracked model        |
| --------------------- | -------------------------------------------- | ---------------------- |
| change history        | correlated entry, attributed to the operator | **none, deliberately** |
| touched-record ledger | entry                                        | entry                  |

AC1's purpose — an import's effects are attributable and findable — holds for every
model. Its wording holds for eight. A reviewer matching words will read AC1 as unmet;
that is expected, and **D42.8** in the breakdown is the decision that says so. Same supersession shape as D42.6.

### The capture is the ENGINE's, not the definition's

Leaving each importer to call `captureChange` works until the one that forgets, and an
import with no history is indistinguishable from an import that changed nothing. The
engine knows the model and the record id, so it reads the row on both sides and lets
`diffFields` decide. A definition cannot opt out and cannot get it wrong. It costs two
reads per row and **only for the eight tracked models** — an untracked import returns
before the first query.

### 🔒 A silent failure found while building it, and closed at boot

The generic read addresses a row as `where: { id }`. **Three of the eight tracked models
have no `id`** — `Setting` by `key`, `RoleAssignment` and `RoleCapability` by composites
— so a generic read of any of them returns nothing and the history for that import is
simply not written, with no error, on the model whose whole tracking rationale is that
_"a setting changed quietly is the classic cause of an outage nobody can explain"_.

`define.ts` now refuses such an importer at boot. **My hand-written list of those models
was wrong on its first run** — I had `Setting` and `RoleCapability` and missed
`RoleAssignment` — and the schema-derived test in `history-registry.test.ts` caught it
immediately. That test is why the set is checked rather than trusted.

### One batch for a run, not one per row

Best-effort gives each row its own transaction, so without a pinned batch a twelve-row
import writes twelve unrelated events. `withImportAttribution` pins the batch and the
operator into the request context for the whole run, which makes "the history this import
caused" one indexed lookup on `change_records.batch_id`.

### Three meta-tests caught this endpoint, and one of them changed the design

Running `test/endpoint/_meta` after adding the route failed three ways, all mine:

1. **`organization-scope-reads`** flagged `loadFailureReport` reading a job by raw id with
   no organisation narrowing. Fixed structurally rather than by exemption: it now takes
   the authorised job ROW, so an unscoped read is not expressible. Its only source is
   `requireOwnTransferJob`.
2. **`list-pagination-contract`** flagged the response for carrying a keyset cursor and no
   `total`/`page`/`pageSize`. **I had it wrong.** No other endpoint in this API speaks the
   keyset dialect, so it would have been a second pagination contract in the surface —
   one clients must learn and one `#531` does not describe. Converted to the house
   offset contract. The cost is honest: `total` is a `count(*)` over one job's rows, and
   a deep page pays an offset scan. Both are cheaper than a surface with two ways to page.
3. **`list-filter-contract`** then required a filter contract or a stated reason. Declared
   in `NO_FILTERS`: the ledger is read in the order the file was applied or not at all,
   and re-sorting it by `target_type` loses the correspondence to the operator's
   spreadsheet, which is the only thing that lets them find the causing line.

### Verified by breaking it

| Sabotage                                                | What failed                               |
| ------------------------------------------------------- | ----------------------------------------- |
| Record skips in the ledger alongside changes            | 3 tests — the whole of AC4                |
| Drop the pinned batch, so each row mints its own        | 2 tests, incl. the twelve-row run         |
| (found, not staged) a wrong `TRACKED_MODELS_WITHOUT_ID` | the schema-derived test, on its first run |

Restored by hash rather than by `git checkout --`: both files carried uncommitted work at
that point, so a checkout would have discarded the task rather than the sabotage. **That
is not hypothetical — it happened earlier in this task** on `retention/registry.ts` and
silently removed the purge job; caught by grep, restored by hand.

### AC coverage

| AC                                     | State                                                                                                                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — history attributed and correlated  | met in purpose, **not in wording** — see above                                                                                           |
| 2 — listable in one indexed query      | met; `(job_id, id)`, offset-paginated per the house contract                                                                             |
| 3 — marked created or updated          | met; reversal differs, which is why it is recorded rather than inferred                                                                  |
| 4 — only records that ACTUALLY changed | met; a skip is absent, asserted by re-uploading an unmodified file                                                                       |
| 5 — retention per M37                  | met; `retained`, matching `ChangeRecord`, and asserted against `TransferRowError` being `purgeable` so the two cannot be quietly unified |

## Registries and pinned counts — T42.2e

- **New model `TransferTouchedRecord`** — `scoped("TransferJob")`; personal-data personal
  via parent, `export: "none"`, `erase: "retain"`; retention **retained**, matching
  `ChangeRecord`. It holds a model name, a record id and an action, so unlike its sibling
  there is nothing in it to purge on a third party's behalf.
- **New endpoint** `GET /admin/imports/jobs/{id}/records`, in a new
  `src/routes/admin/imports.routes.ts` registered in `routes/admin/index.ts`.
- **Endpoint count 623 → 624.** Bundle map 96 → **97 bundles**; new bundle **T30.111**
  from my reserved block 111–114. ONE bundle for the whole import route file rather than
  one per task — a second bundle over one file would give two work units a claim on it.
- **`test/endpoint/_meta/bundle-map.test.ts`** — T30.111 added to the pinned under-floor
  list, temporary by construction: it reaches the floor when T42.2f adds the upload,
  preview and apply routes to the same file.
- No i18n change in this task. No other pinned count changed.

## T42.2f — Hostile-file handling, and the rest of the import surface (#365)

`src/services/import/upload-gate.ts`, `import.service.ts`, four more routes,
the `import_file` upload policy + migration `20260902110000`, XLSX cell/row
bounds, five committed hostile fixtures, and
`test/integration/import-hostile-files.test.ts` (13) + 4 more endpoint tests.

**The order of the guards IS the security property.** Permission → policy →
format → object → job row, as a sequence and not a set. AC7 asks that a rejection
retain no file, and the cheapest guarantee is never to write one: the upload is
held in memory, bounded by the policy that was just applied, and reaches storage
only once the operator, the importer and the file have all been accepted. The
alternative — store first, validate after — needs a cleanup path that must be
correct on every unhappy path including the ones nobody predicted.

**The size and type bounds are an M36 policy, not two constants.** The instance
already has one answer to "how large may an upload be"; hard-coding it here would
make the limit on the most dangerous upload in the back office the one limit
nobody can inspect. `import_file` is seeded by both `systemPolicies()` and the
migration, and `upload-policy-seed.test.ts` asserts the two agree.

### ⚠️ AC4's wording is superseded by D42.6; its purpose is met in full

The guard is reversible and runs the other way — ingest deneutralises, storage
holds the true value, egress neutralises. A cell beginning `=` is inert text in
this process; it becomes a formula on the machine of whoever opens the EXPORT.
Asserted both ways: every hostile value from `formulas.csv` is inert once
written, and five round trips add no apostrophes — which one-way escaping cannot
do, and which T42.3d AC1 needs.

### AC6 was not met until the test said so

The app-wide limiter keys on the client IP. AC6 says **per operator**, and the
difference is not pedantry: several operators in one office share an address, so
an IP-keyed limit means one person uploading a batch locks out their colleagues
— while an attacker holding a session never needed to share anybody's address.
The import routes now carry a `keyGenerator` on the account. The IP ceiling still
applies underneath. There is a test for the colleague.

### The fixture that passed while asserting nothing

`huge-cell.xlsx` was first built as 70 KiB of one repeated character. The test
passed — and it was passing on the **ZIP ratio guard**, which refused the archive
before the cell bound was ever consulted. The fixture is now a sha256 chain:
deterministic, and about 1.8:1, so the cell bound is what fires. A guard that has
only been seen to refuse is not known to be the guard that refused.

**The XLSX reader had no cell or row bound at all** — only the CSV reader did.
Added, at the same numbers, because an operator told their file has too many rows
should get the same answer whichever format they saved it as.

### Verified by breaking it

| Sabotage                                | What failed                                                                        |
| --------------------------------------- | ---------------------------------------------------------------------------------- |
| Store the object before the gate agrees | both AC7 tests, on `objects.size` — not on the error, which was still correct      |
| Drop the per-cell bound                 | the AC3 refusal and the keyed-error sweep                                          |
| Key the rate limit by IP again          | the colleague test, plus a bleed into the next test — which is what an IP key does |

### AC coverage

| AC                                 | State                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------- |
| 1 — rejected before parsing        | met; policy → format → parse, asserted on size, type and empty                        |
| 2 — bomb refused unexpanded        | met; refusal proven to be the RATIO by reading the same archive with the limit raised |
| 3 — enormous cell rejected         | met; and the reader gained the bound, which it did not have                           |
| 4 — formula cannot reach an export | **purpose met, wording superseded by D42.6**                                          |
| 5 — keyed error, no partial write  | met; every hostile fixture asserted to carry a `transfer.import.*` key                |
| 6 — rate-limited per operator      | met, after being corrected from per-IP                                                |
| 7 — no file retained on rejection  | met; asserted by counting stored objects, not by reading the error                    |

## A defect of my own, found and fixed: the reader was an unreviewable binary

`xlsx-reader.ts` used two literal NUL bytes as a sentinel in `decodeXmlText`. Git,
grep and every review tool classify a file containing NUL as **binary** — the diff
read `Binary files differ`, so all 375 lines of the file this milestone's parsing
rests on would have reached the merge request unreviewable. Replaced with `\u0000`
escapes. The file is new in this branch, so the MR now shows it as ordinary text.

## Registries and pinned counts — T42.2f

- **New system upload policy `import_file`** — `POLICY_KEY`, `systemPolicies()`,
  and migration `20260902110000_import_file_policy`. Private, 25 MB, `csv`/`xlsx`
  extensions, `RAW` kind.
- **Endpoint count 624 → 628**; four routes added to the existing
  `imports.routes.ts`. **T30.111 is now at the floor of 5** and was REMOVED from
  the pinned under-floor list in `bundle-map.test.ts` — the entry said it was
  temporary and it was.
- `test/endpoint/_meta/list-pagination-contract.test.ts` — two exemptions added:
  the importer catalogue (a code-owned registry, the exporter catalogue's twin)
  and the preview response (a bounded SAMPLE, not a page).
- `src/i18n/messages/{en,fa}/transfer.ts` extended. Parity green.
- Five hostile fixtures committed, 39 KB in total.

## T42.3d — The price importer (#369)

`src/services/import/definitions/prices.import.ts`, registered in the importer
registry, with `test/integration/import-prices.test.ts` (7 + 1 deliberate skip).

**AC1 is a real round trip and it passed on the first run.** The test exports
through the actual export engine, feeds the produced bytes straight back through
the actual import engine, and expects nothing to change. It is worth more than
the rest of the file: if formatting, coercion, minor units or the column pairing
were corrupting a value anywhere, it shows here as a diff rather than as a
theory.

**The columns are the exporter's, so there is nothing to drift.** The usual way
to fail AC1 is a pair that agrees today and disagrees next month. `exporterKey`
points at `catalog.prices` and the engine derives the set — one list, one source.

**The whole identity tuple is read-only.** `reference`, `productUnit`,
`priceList` and `currency` together ARE the record — `EntryPrice` is unique on
exactly those four — so a writable one would let a corrected spreadsheet move a
price onto another product, which looks like an update and is a move.

### 🔴 AC1 was NOT met when first written, and the round trip is what found it

The preview inferred a row's action from its match: matched meant update, no
match meant create. It had no way to say **skip**, so re-importing an unmodified
export previewed as "every row will be updated" — telling an operator that an
untouched file will change their whole catalogue. AC1 says the preview must
report zero updates, and it reported two.

The fix is not a special case. **The preview now runs the definition's real
`apply`**, inside the transaction it already rolls back unconditionally. The same
code decides both times, so the preview and the apply cannot disagree about what
a row will do — it is predictive rather than plausible. Nothing else was needed
because the rollback was already unconditional.

That change made `import-preview.test.ts`'s stub `apply` unrealistic, so it is
now a real one that really writes. **The AC1 "writes nothing" snapshot is
stronger for it**: the preview genuinely attempts a create and two updates, and
the database still shows no write. Before, it asserted that a preview which did
nothing wrote nothing.

### AC6 is NOT met, and it is skipped rather than quietly dropped

The preview reports the **stored** figure. AC6 asks for the effect a buyer would
see through price lists, customer groups and campaigns — one row × N buyer
contexts, which `PreviewRow` has no shape for. Building it here would put a
second pricing engine inside the import preview, and the risk the AC names is
exactly where an approximation is worse than nothing: an operator told "this
becomes 50.00" when a campaign will keep charging 42.00 has been actively misled.

**An import preview is about what will be written, not about what a buyer will be
charged.** That is why this is a split and not a shortfall: the resolved figure is
a pricing question that happens to be asked from an import screen, and it belongs
with the pricing engine rather than inside the transaction the preview rolls back.

Filed as **#673** with the design sketch, and carried into **M57 — Import / Export
Follow-ups**. The test exists, `it.skip`ped, with the reasoning in its doc comment
— so the gap is visible in the suite and not only in a document.

### Verified by breaking it

| Sabotage                                                               | What failed                                                                             |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Narrow the match rule by organisation — the precedent's documented bug | AC4: it **created a price against another organisation's product**, reported as success |
| Revert the preview to inferring the action from the match              | AC1's round trip and the old-vs-new count                                               |
| Never return `skip` from `apply`                                       | three tests, including AC1 and the JPY case                                             |

### AC coverage

| AC                                                                 | State                                                                                                             |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| 1 — unmodified round trip is lossless                              | met, through both real engines, after the preview half was fixed                                                  |
| 2 — old vs new, applying exactly those rows                        | met                                                                                                               |
| 3 — negative / wrong currency / unknown reference reported per row | met, with the offending value echoed back                                                                         |
| 4 — out of scope REFUSED, not skipped                              | met; sabotage proved the alternative creates a price on someone else's product                                    |
| 5 — resolved prices reflect the change immediately                 | met; there is no cached price layer for `EntryPrice`, and the test reads back through the rows the resolver reads |
| 6 — preview shows the RESOLVED effect                              | ❌ **NOT MET** — #673, with a skipped test as its specification                                                   |
| 7 — non-2-decimal minor units                                      | met; asserted with JPY at `minorUnit: 0`                                                                          |

**No change history per price, by design.** `EntryPrice` is not history-tracked;
tracking is opt-in and eight models have it. The record of what an import did to
prices is the touched-record ledger, which covers every model — **D42.8** exactly.

### Two things only the whole suite caught

Neither is T42.3d's, and both are the milestone's; both were found by a guard
somebody else wrote, which is the argument for running the full suite rather than
the touched files.

**`upload_policies` was a pinned count, and T42.2f raised it.** The `import_file`
policy made a clean database show four system policies where
`reset-leaves-no-rows.test.ts` pinned three. Rather than write `4`, the count is
now **derived** — `systemPolicies().length` — which is the idiom the units, the
stock reasons and the numbering series already use beside it. A pinned number two
lanes each increment is silently wrong at the merge; a derived one cannot be. So
this changed a pinned count and then removed the pin: **`upload_policies: 3` →
`systemPolicies().length`**, 4 today.

**`POST /admin/imports/jobs/{id}/apply` added an unbounded input.**
`previewToken` was `{ type: "string" }` with no `maxLength`, and the conformance
ratchet refuses a new one. Bounded at `minLength: 16, maxLength: 128`, matching
the organisation invite token — the value is only ever hashed and compared, so
nothing needs to accept more. **The baseline file was not touched**: the debt
ratchet may only go down, and editing it to accept a new field is how a ratchet
stops ratcheting.

## Testing & verification

| Gate                  | Result                                             |
| --------------------- | -------------------------------------------------- |
| `typecheck`           | exit **0**                                         |
| `lint`                | exit **0**                                         |
| `format:check`        | exit **0**                                         |
| `gen:inventory:check` | exit **0**                                         |
| `gen:bundles:check`   | exit **0**                                         |
| `vitest run`          | **605 files, 5860 tests — 5859 passed, 1 skipped** |

Run unpiped, one command per line, each exit code read on its own — never through
`tail`, whose own exit status is what `$?` would report.

This branch adds **eight test files and 83 tests** of its own, plus assertions to
`retention-registry`, `history-registry` and `endpoint-bundles`. The whole-suite
totals are quoted as measured on this branch rather than as a delta: the baseline
I last measured was against a `main` that has since moved four times, and a
remembered number is not a measurement.

Every new guard in this branch was verified against the broken code — thirteen
sabotages across the five tasks, each with the failing message recorded in the
section above it. The two failures the final full run surfaced are recorded under
T42.3d; both were guards written by other people catching this branch, which is
the argument for running the whole suite and not the touched files.

## Behaviour / compatibility

Additive. No existing endpoint changes shape, and the export half merged as !108
is untouched except where the import shares its parser and its object store.
`previewToken` on the new apply endpoint gained a length bound before it was ever
released, so no client can have depended on the unbounded form.

## Migrations & ops

Four migrations, all additive — new tables and nullable columns, no destructive
statement, no backfill:

| Migration                                 | What                                                        |
| ----------------------------------------- | ----------------------------------------------------------- |
| `20260901180000_transfer_import_columns`  | The import-side columns on `TransferJob` + one unique index |
| `20260901460000_transfer_row_errors`      | `TransferRowError`, one row per failed spreadsheet row      |
| `20260902100000_transfer_touched_records` | `TransferTouchedRecord` + `TransferTouchAction`             |
| `20260902110000_import_file_policy`       | The `import_file` upload policy row                         |

Each references only tables that existed on `origin/main` when this branch was
cut, plus its own — the migration-order rule holds.

No new environment variable, no one-off script, no manual step. The
`import_file` policy is written by its migration, so an instance that applies
these migrations can accept an import upload without any operator action.

## Security 🔒

- **A record the operator may not write is REFUSED, never skipped and never
  created.** Sabotaging that produced a price on another organisation's product,
  reported as a successful import — the precedent's documented bug, reproduced
  deliberately and then closed.
- **Hostile files are bounded before anything inflates.** A decompression bomb is
  refused from the central directory, before a byte is inflated; cell size and
  row count are bounded inside the reader.
- **The preview nonce is stored hashed**, on the same reasoning as the download
  token, so a leaked job row cannot confirm somebody else's import.
- **Rate limits are per operator, not per IP** — a per-IP limit behind a shared
  office address is a limit on the office.
- **A database error never reaches the operator's report**; only the row number
  travels, because a driver error can carry column values from records this
  operator never asked about.
- **The failure report deliberately echoes the operator's own offending value**,
  which inverts the export rule. Both directions have the reasoning written
  beside them.
- **The formula guard is reversible** (D42.6): egress neutralises, ingest
  deneutralises, so a round trip does not accumulate apostrophes.
- Both new models are classified in `scoped-tables.ts` and `personal-data.ts`,
  and both carry a retention policy.

## Reviewer guide

Start with these three:

1. **`src/services/import/define.ts`** — the importer contract, and the boot
   guards that make a malformed definition fail at start rather than at row 4,000.
2. **`src/services/import/preview.ts`** — the phase the precedent does not have.
   The rollback is the mechanism, not a safety net, and the comment above
   `importer.apply` is the one design decision in this branch that changed after
   a test disagreed with it.
3. **`src/services/import/ledger.ts`** — `TRACKED_MODELS_WITHOUT_ID`, and why
   that list is derived by a test from the schema rather than written by hand.

Then `prices.import.ts` as the worked example of what a definition costs.

## A flake that is not this branch's, fixed here with its issue linked

The final full run failed one test — **`report-schedules.test.ts`, "links an M42
export and embeds no figures"**, which is M43's. It asserts
`JSON.stringify(context)).not.toContain("42")`, and `context` carries
`downloadUrl`, whose last path segment is a freshly minted 43-character token:

```
downloadUrl: "https://api.test/admin/exports/download/XsriPsILWXkfBvEJQarYN2tqF42Gvy9ZoX1vnHHipKg"
```

The `42` is inside the token. No rendered field carried a figure — the test is
right about the code and wrong about its own haystack, and it finds a false
positive in roughly **1% of runs** (42 adjacent pairs, each 1/64²). It passed on
the run before and would have passed on the next.

Filed as **#676** and fixed here, under the "small, local, obviously-correct fix
may ride with the issue linked" rule: one assertion, no behaviour touched, and it
is **not** needed to make anything in M42 pass. It is here because a 1% flake in a
shared suite costs whoever meets it next an hour hunting a regression that is not
there. The rendered fields are searched and the random segment is not; the URL's
shape assertion on the line above is what actually forbids a figure inside it.

**The guard was re-verified against the broken code after the change** — adding
`total: "42"` to the notification context failed it, with the received string now
showing only the rendered fields.

## Refs

Closes #360
Closes #361
Closes #362
Closes #363
Closes #364
Closes #365
Closes #369
Closes #662
Closes #676
Closes #86
Closes #87
Closes #88

**#351 is deliberately NOT in that list**, and the breakdown already settles it.
T42.0a in `docs/milestones/M42-import-export-engine.md` reads:

> **ANSWERED ON BEST PRACTICE — see D42.3 (retention) and D42.4 (permission
> split, recorded reason, non-exportable entities).** The owner authorises the
> engineering, not the legal validity, so this gate stays formally open — the
> same posture M40 took on invoicing.

Nothing in this branch answers the legal question, and the gate staying open is
the gate working. Closing it as a side effect of the epic above it would retire a
question nobody has answered.

- Breakdown: `docs/milestones/M42-import-export-engine.md`
- Export half: !108. #85 closed with it.
- #351 stays **open** by design — an owner gate, not engineering.
- Filed while building: **#670** (single-brace placeholders rendering literally —
  fixed on main by the coordinator, main's version taken here), **#673** (T42.3d
  AC6, the resolved-price preview, with an `it.skip`ped test as its spec).

## Checklist

- [x] Every AC ticked, or reported unmet with the reason — two are reported
      unmet: T42.3d AC6 (#673) and T42.2f AC4, whose wording is superseded by
      D42.6 while its purpose is met in full.
- [x] Green gate: typecheck · lint · format · generated artefacts · full suite
- [x] Registries: `scoped-tables.ts`, `personal-data.ts`, `retention/policy.ts`,
      `retention/registry.ts`, `history/registry.ts`, the bundle map and the
      endpoint inventory all updated; en/fa parity green
- [x] Pinned counts reported with old and new values
- [x] No AI trace

## Open questions

None.
