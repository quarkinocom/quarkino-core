# Milestone M42 — Import / Export Engine (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 27 of 27 issues closed. The status line below is the one this document carried while the milestone was built.
>
> Status: **APPROVED and briefed, 2026-08-30.** Open questions answered in `## Decisions taken`.
> Blocked on M38 (a stock column that means something) — brief is ready, dispatch is not.
>
> Issues #85–#88 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T42.<n><letter>`, where `<n>` matches the product-scope task it expands.

## Recap — goal (from → to)

- **From:** one narrow export and no import at all. `exportFormSubmissionsCsv(formId)`
  ([src/services/form/csv-export.ts](../../src/services/form/csv-export.ts), **58 lines**) builds a
  CSV synchronously, inside the request, for one entity. Nothing else is exportable and nothing is
  importable — repricing a catalogue means editing each product by hand, and onboarding a white-label
  instance with an existing catalogue has no supported path.
- **To:** an entity gains export by registering a definition; exports stream, run as jobs and land as
  private files behind signed expiring links; imports validate per row, preview before they write,
  and report every failure precisely enough to fix and re-upload.

**Effort:** L. **Deps:** M33 (an export is the largest disclosure the system can perform in one
action, and it must respect record and organisation scope), M36 (generated files are assets on the
same storage path with the same policies), M37 T37.1 (a bulk import that leaves no change history is
not diagnosable). **Needed by:** M43 (report exports), white-label onboarding.

The registry pattern this milestone needs is **already established four times over** —
`src/services/admin-bulk/`, `src/services/admin-search/`, `src/services/dashboard/widgets/` and
`src/services/notifications/events/` all use the same `define.ts` / `registry.ts` / `types.ts` shape
with boot-time guards. This milestone adds a fifth and a sixth to the same pattern, which is why its
contracts are M rather than L.

## What the Quark precedent actually shows

`Modules/DataTrader` is a complete import/export engine with exporters registered from **seven**
different modules. It gives the shape, one idea we do not have, and two failures that are worth more
than the successes because they are exactly the failures our issues predict.

### Take

| Finding                                                                                                                                                                            | Where                              | Why it matters                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One table for both directions** — `data_trades(slug, class, is_export, status, file_name, file_size, file_path, records_count, failed_count, starts_at, ends_at, group, client)` | `data_trades`                      | #85 and #86 propose separate `ExportJob` and `ImportJob`. The precedent unified them, which buys one queue, one status screen, one retention rule and one audit shape. Worth deciding deliberately → **T42.1a**.                               |
| 🔑 **`data_trader_relations(data_trade_id, model_id, model_name)`** — a polymorphic link from the job to **every record it touched**                                               | `data_trader_relations`            | **Absent from our scope.** #86 says a bad import should be "reversible in principle" and gives no mechanism. This is the mechanism: after the fact, "which records did job 412 create or change?" is a query. → **T42.2e**                     |
| **The failure record carries the original row** — the code writes `errors`, `data`, `row_number` and `title` per failure                                                           | `ImporterAbstract.php:65`          | Keeping the offending row's own data is what makes #86's "fix and re-upload" report possible at all. → **T42.2d**                                                                                                                              |
| **`withElectors(array $electors)`** — an exporter is driven by the **same filter objects the admin grid uses**                                                                     | `DataTraderService.php:175`        | 🔑 The concrete form of #85's vague "filters": export exactly what the operator is looking at. We already have `src/services/admin/saved-view.service.ts` and `src/services/admin-search/`, so this is a connection, not a build. → **T42.1h** |
| **The definition declares its own filter form, validator and permission** — `form(FormBinder)`, `getValidator()`, `hasPermit()` on the abstract                                    | `DataTraderService.php:108,120,97` | Confirms "each entity contributes only a definition", including its permission.                                                                                                                                                                |
| **The importer declares `mapping()` and `getExcelColumns()`**                                                                                                                      | `ImporterAbstract.php:279,291`     | Column mapping is part of the definition, which is what makes the export/import round trip symmetric.                                                                                                                                          |
| **Scaffolding commands** — `MakeExporterCommand`, `MakeImporterCommand`                                                                                                            | `Console/`                         | A small thing that says the abstraction was used often enough to be worth generating.                                                                                                                                                          |

### Refuse

| Anti-pattern                                                                                                                                                                                                               | Evidence                     | Our rule                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴 **The whole result set is materialised in memory.** `ExporterAbstract implements FromCollection`; `collection()` caches `getData()` whole, and `run()` then calls `$this->collection()->count()` after writing the file | `ExporterAbstract.php:67,81` | This is **precisely** the failure #85 predicts — "a naive implementation that materialises the result set will work in development and fail on the first real dataset". The precedent did it. T42.1b streams, and proves flat memory under the performance harness rather than asserting it. |
| 🔴 **The import has no preview and no failure policy.** `array()` loops the rows and writes each one immediately, counting `saved_counter` and `failed_counter` — no dry run, no transaction, no all-or-nothing            | `ImporterAbstract.php:152`   | An operator finds out what a file does by running it against production. #86's two-phase flow is the whole improvement, and T42.2b's "preview genuinely writes nothing" is its load-bearing assertion.                                                                                       |
| 🔴 **A row the operator may not touch is silently skipped.** `if ($this->hasPermit()) { … }` sits inside the row loop with **no else** — the row increments neither the saved nor the failed counter                       | `ImporterAbstract.php:152`   | The exact failure #86 AC9 names: "rows outside their scope are refused rather than silently skipped". A silent skip reports a successful import that did less than it said. → **T42.2c AC5**                                                                                                 |
| 🔴 **`Excel::import($this, $file_path)` on an operator-supplied file, straight in**                                                                                                                                        | `ImporterAbstract.php:65`    | No size bound, no type bound, no formula neutralisation, no zip-bomb defence visible. This is the highest-risk endpoint in the back office and it is treated as trusted input. → **T42.2f**                                                                                                  |

## Entry criteria

- [x] **Owner gate T42.0a — answered on best practice, 2026-09-01.** D42.3 settles retention; **D42.4**
      settles the permission split, the recorded reason and the non-exportable entities. The owner
      authorises the ENGINEERING, not the legal validity, so the gate stays formally open — the same
      posture M40 took on invoicing.
- [x] M33 merged (25/25) — scope-aware export is not an add-on; an export that ignores scope is a
      data breach with a progress bar.
- [x] M36 merged — generated files are assets under the same storage and policy machinery. Its only
      open tasks (T36.3, presigned direct-to-storage **upload**) are deliberately deferred and do not
      touch this milestone: T42.1c builds its signed **download** on the M18 gated-token pattern.
- [x] M37 T37.1 merged (18/18) — a bulk write with no change history cannot be diagnosed afterwards.
- [ ] Owner approves this breakdown.

## Ground that moved after this document was written

Written 2026-08-30. **M40, M41, M46 and M47 landed on `main` over 2026-08-30/31** — 290 files and
roughly 36 000 lines. What follows is the difference between the codebase this was planned against
and the one it will be built in.

### 1. M33 is done, so T42.1d's central assertion is writable now

The document's risk 8 said this milestone's scope assertion could not be written if M33 slipped.
**It did not: M33 is 25/25 closed**, `src/services/authz/scoped-tables.ts` exists, and every model
in the schema has already declared which organisation owns it. T42.1d's "Current state" line — _M33's
record and organisation scoping does not yet exist to be honoured_ — is stale. It exists. Reuse it.

### 2. The personal-column list is DERIVED, never re-enumerated

`src/services/privacy/personal-data.ts` now answers, for every model in the schema, whether a column
is data about a person. It fails closed: a model that has not answered fails the test by name.

**So T42.1d's personal columns come from that file and from nowhere else.** An exporter definition
that carries its own list of personal columns is a second source of truth, and the two will disagree
the first time a column is added to one of them — which is exactly the drift `personal-data.ts` was
built to end. The rule is the one already settled for provider egress: _if a column is person data for
erasure, it is person data for export._ One source, plus a test asserting the two cannot drift.

### 3. Every new model must reach the fail-closed registries

The job model this milestone adds is subject to all of these:

| registry                                | the question it asks                                                                         | how it fails                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `src/services/authz/scoped-tables.ts`   | which organisation owns a row — **every** model answers, and a global one carries the reason | reads `prisma/schema.prisma`; the test names the undeclared model |
| `src/services/privacy/personal-data.ts` | is this data about a person, and what becomes of it on export and erasure                    | same shape, same test                                             |
| `src/services/retention/policy.ts`      | retained or age-purgeable, and the window                                                    | a purge job naming a retained table throws at module load         |
| `src/services/history/registry.ts`      | which models carry a change history — **opt-in**, so silence is a valid answer               | nothing fails; the omission is the decision                       |

D42.3 already anticipated the third row. The first two it did not, and they are not optional.

### 4. Two file names are wrong

`src/services/media/upload-policy.service.ts` is actually `src/services/media/upload-policy.ts`.
Everything under `src/services/export/` and `src/services/import/` is correctly named as _new_ — this
milestone creates those directories.

## Exit criteria — the milestone DoD

1. An entity gains export by registering a definition; the engine handles queueing, streaming,
   formatting, storage, links, scope, audit and retention.
2. Memory use is **flat** under the performance harness regardless of row count — measured, not
   assumed.
3. An export returns exactly the rows the requester could have listed, asserted **by row count** for
   record-level and organisation scope.
4. An import previews before it writes, and the preview provably writes nothing.
5. Every failed row reports its number, column, value and a keyed reason, and the report can be
   corrected and re-uploaded without restructuring.
6. Every record an import touched is recoverable from the job, so a bad import is diagnosable.
7. Which columns are personal is read from `personal-data.ts` and asserted to be, so an exporter
   cannot carry a second list that drifts from the erasure's.
8. The job model has answered `scoped-tables.ts`, `personal-data.ts` and `retention/policy.ts`. Each
   fails closed; none is optional.
9. Green gate on every commit; no AI trace.

## Task dependency order

```
T42.0a (owner gate: the disclosure policy)
   │
T42.1a  job model + exporter contract
   ├── T42.1b  streaming CSV/XLSX, flat memory
   │      ├── T42.1c  private output + signed requester-bound link
   │      ├── T42.1e  progress, cancellation, failure
   │      └── T42.1g  migrate the submissions export
   ├── T42.1d  scope, permission, personal-column gating
   │      └── T42.1f  audit + file retention
   ├── T42.1h  filters from the admin grid / saved views
   │
   └── T42.2a  importer contract + defensive parsing
          ├── T42.2f  hostile-file handling
          ├── T42.2b  the preview phase
          │      └── T42.2c  the apply phase + failure policy
          │             ├── T42.2d  per-row failures + correctable report
          │             └── T42.2e  change history + the touched-record ledger
          │
          └── the concrete set:
                 T42.3a  customers · T42.3b  orders
                 T42.3c  price export ── T42.3d  price import
```

## Effort roll-up

| Task   | Effort       | Task   | Effort |
| ------ | ------------ | ------ | ------ |
| T42.0a | S (decision) | T42.2a | L      |
| T42.1a | M            | T42.2b | M      |
| T42.1b | L            | T42.2c | L      |
| T42.1c | M            | T42.2d | M      |
| T42.1d | M            | T42.2e | M      |
| T42.1e | M            | T42.2f | M      |
| T42.1f | M            | T42.3a | M      |
| T42.1g | S            | T42.3b | M      |
| T42.1h | M            | T42.3c | M      |
|        |              | T42.3d | L      |

**4 L + 13 M + 2 S.** The export half and the import half are separable merge requests, and the
export half is worth shipping first because it is useful alone.

---

### T42.0a — Owner gate: the disclosure policy `effort:S` · deps: none

> **ANSWERED ON BEST PRACTICE — see D42.3 (retention) and D42.4 (permission split, recorded reason,
> non-exportable entities).** The owner authorises the engineering, not the legal validity, so this
> gate stays formally open — the same posture M40 took on invoicing.

**Goal / why:** an export endpoint is the fastest legitimate way to remove a database from a
building. Before building one, the owner decides what may leave and who may take it.

**Personas:** 🔒 Security · 📊 Product · 💰 Finance

**Current state:** no export exists beyond form submissions, and no policy exists at all. There is no
declared notion of which fields are personal, and no permission that separates "export the orders"
from "export the customers with their addresses".

**Target state:** a written policy naming, per exportable entity, which columns are personal data,
whether they may be exported at all, and which permission is required; whether exported files may
contain personal data at rest and for how long; and whether an export requires a recorded reason.

**Affected files (likely):** `docs/milestones/commerce-decisions.md`, this document.

**Sub-tasks:**

- [ ] Classify the columns of each entity in scope as personal or not.
- [ ] Decide the permission split — the base export permission versus the personal-column permission.
- [ ] Decide the retention of generated files containing personal data.
- [ ] Decide whether an export requires a stated reason recorded in the audit entry.
- [ ] Decide whether any entity is simply not exportable.

**Acceptance Criteria (AC):**

1. Given the policy, then T42.1d's column gating is written against it rather than against a guess.
2. Given the retention decision, then T42.1f implements exactly that period.
3. Given an entity declared non-exportable, then no exporter is registered for it.
4. Given the reason requirement, then T42.1f's audit entry carries it or explicitly does not.
5. A generated file containing personal data is `purgeable` at 7 days from generation, whether
   collected or not, with the window as a setting (D42.3).
6. Given the file is purged, then the JOB ROW survives and records the purge — that an export happened
   is an audit fact and outlives the data it produced.
7. Given the classification, then it lives in `src/services/retention/policy.ts` so the boot guard
   covers it, not in a comment.

**Definition of Done (DoD):**

- [ ] The owner has decided, in writing
- [ ] T42.1d and T42.1f rewritten against it
- [ ] No code written under this task

**Test notes:** none — this task's output is a decision.

**Risks / edge cases:** the default answer, "export everything and gate it later", produces an
audit trail full of exports nobody can justify afterwards.

---

### T42.1a — The job model and the exporter contract `effort:M` · deps: T42.0a

**Goal / why:** the record and the definition, following the four registry conventions this codebase
already uses.

**Personas:** 🗄️ Data · 🌐 API

**Current state:** no job model. The registry pattern is well established — `admin-bulk`,
`admin-search`, `dashboard/widgets` and `notifications/events` each use `define.ts` / `registry.ts` /
`types.ts` with boot-time guards, and `orders.bulk.ts` shows the per-definition `capability` field
this needs.

**Target state:** a job record carrying entity, filters, requester, status, progress, row count,
output object key and size, error and timings; and an exporter definition declaring key, label, required
capability, column set with labels and formatting, personal-column marking, and a **streaming**
query. Registered from anywhere, guarded at boot.

> **Design decision to record:** the precedent uses **one** `data_trades` table with an `is_export`
> flag; #85 and #86 assume two. One table buys a single queue, status screen, retention rule and
> audit shape. Decide here and record why.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/export/{define,registry,types}.ts`, `src/lib/queue/queues.ts`,
`src/routes/admin/`.

**Sub-tasks:**

- [ ] Decide and record: one job table or two.
- [ ] Job model with status, progress, counts, output object key and size, error and timings (D42.5 — NOT an `Asset`).
- [ ] Exporter definition contract, mirroring the existing registry conventions exactly.
- [ ] Boot-time guards: duplicate keys, unknown capabilities, columns without labels.
- [ ] A new queue alongside the eight already in `queues.ts`.

**Acceptance Criteria (AC):**

1. Given a registered exporter, then it appears in the registry and its key is unique — a duplicate
   fails at boot, not at request.
2. Given a definition naming an unknown capability, then boot fails with a clear message.
3. Given the definition shape, then it matches the conventions of the existing four registries —
   asserted by inspection and stated in the MR.
4. Given a job, then it records requester, entity, filters, status, progress and timings.
5. Given the one-table-or-two decision, then it is recorded in this document with its reasoning.
6. Given a column declared personal, then the registry knows it — the marking lives on the definition,
   not in a separate list that can drift.
7. One `TransferJob` table carries both directions (D42.1); there is no separate import and export
   table, and the direction is an ENUM column rather than a boolean.
8. Given a status vocabulary, then one set of values serves both directions — a status meaningful for
   only one direction is refused at the write, not tolerated as null.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1 and AC2 are boot-time guards; the existing registries' tests are the model.

**Risks / edge cases:** AC6 matters — a personal-column list kept beside the definition will fall out
of date the first time a column is added.

---

### T42.1b — Streaming generation, CSV and XLSX `effort:L` · deps: T42.1a

**Goal / why:** the task the precedent got wrong. Memory must be flat regardless of row count, and
that has to be **measured**.

**Personas:** 🗄️ Data · ⚙️ DevOps · 🧪 QA

**Current state:** `exportFormSubmissionsCsv` loads all submissions with `findAllSubmissionsByForm`
and builds the whole string via `toCsv`. It is fine for its scale and is not the model for this
engine. The precedent's `FromCollection` + cached `collection()` is the same shape at a larger scale
and is the documented failure.

**Target state:** cursor- or keyset-paged reads feeding an incremental writer, for CSV and XLSX, with
the column set shared between formats. A performance-harness test asserts flat memory across a row
count large enough to be meaningful.

**Affected files (likely):** new `src/services/export/export.service.ts`,
`src/utils/csv.ts`, `src/worker.ts`, `test/performance/`.

**Sub-tasks:**

- [ ] Keyset-paged query driving an incremental writer.
- [ ] CSV writer streaming to storage rather than to a string.
- [ ] XLSX writer with a streaming implementation, not an in-memory workbook.
- [ ] Shared column set across formats.
- [ ] A performance test asserting flat memory and a documented throughput.
- [ ] Formula-injection neutralisation on **output** as well as input — an exported file is opened in
      a spreadsheet by a human.

**Acceptance Criteria (AC):**

1. Given an export of a large table, then peak memory is flat within a documented bound as the row
   count grows — asserted by the performance harness across at least two very different sizes.
2. Given CSV and XLSX of the same export, then the values are identical and only the encoding differs.
3. Given a cell whose value begins with a formula character, then the exported cell is neutralised and
   cannot execute when opened.
4. Given a job with a very large row count, then it completes and reports progress throughout.
5. Given a value containing a delimiter, a quote or a newline, then it round-trips through the CSV
   writer and reader unchanged.
6. Given the writer, then it never holds more than a bounded number of rows at once — asserted
   structurally, not only by memory measurement.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 in the performance harness
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1 is the assertion that distinguishes this from the precedent. Two very different
row counts with the same peak memory is the evidence.

**Risks / edge cases:** XLSX is the harder half — most libraries build the workbook in memory.
Choosing a streaming writer is a dependency decision that belongs in this task, not later.

---

### T42.1c — Private output and the signed download `effort:M` · deps: T42.1b

**Goal / why:** the file exists; who may fetch it, for how long, and whether the link survives
forwarding.

**Personas:** 🔒 Security · ⚙️ DevOps

**Current state:** `Asset.isPrivate` exists and the M18 gated-download token pattern is the precedent
in this codebase for a private, time-bounded fetch. The submissions export returns its content
directly in the response, which does not generalise.

**Target state:** output written to private storage; retrieval through a signed, short-lived link
**bound to the requester**, single-purpose, and useless after expiry. A forwarded link does not work
for someone else.

**Affected files (likely):** `src/services/export/export.service.ts`, `src/services/media/`,
`src/routes/admin/`, `src/services/audit/audit.service.ts`.

**Sub-tasks:**

- [ ] Output written straight to private storage through `getMediaStorage()`, with no `Asset` row (D42.5).
- [ ] Signed link bound to the requester's identity, with a short expiry.
- [ ] Download endpoint verifying the binding and the expiry.
- [ ] Audit on download, distinct from audit on request.

**Acceptance Criteria (AC):**

1. Given a completed export, then the file is retrievable only through the signed link.
2. Given the link used by a different operator, then it is refused — the binding is asserted, not
   assumed.
3. Given the link after expiry, then it fails and cannot be replayed.
4. Given the output object, then it is not reachable through any public media route — and under D42.5 this holds BY CONSTRUCTION, because there is no `Asset` row for `/media/:id` to resolve. Asserted
   directly.
5. Given a download, then an audit entry records who fetched it and when.
6. Given a failed export, then no partial file is downloadable.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this link points at a bulk disclosure
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 is the one that separates a signed link from a secret URL.

**Risks / edge cases:** signed links get forwarded, pasted into tickets and stored in inboxes. Short
expiry plus requester binding is what makes that survivable.

---

### T42.1d — Scope, permission and personal-column gating `effort:M` · deps: T42.1a, T42.0a

**Goal / why:** an export that ignores scope is a data breach with a progress bar, and an over-broad
one looks perfectly correct until somebody counts the rows.

**Personas:** 🔒 Security · 🗄️ Data

**Current state:** the submissions export checks nothing beyond the route's capability. M33's record
and organisation scoping does not yet exist to be honoured.

**Target state:** the exported rows are exactly the rows the requester could have listed through the
ordinary list endpoint — the same scope predicate, not a parallel one. Personal columns are declared
on the definition and require a second capability, whose use is separately audited.

**Affected files (likely):** `src/services/export/export.service.ts`,
`src/services/admin/admin-resources.ts`, `src/services/auth/`, M33's scoping service.

**Sub-tasks:**

- [ ] Scope predicate reused from the list path, never re-implemented for export.
- [ ] Base capability per exporter; the personal-column capability separate.
- [ ] Requesting personal columns without the capability is refused, not silently dropped.
- [ ] Row count asserted against the equivalent list query.

**Acceptance Criteria (AC):**

1. Given a scoped actor, then the exported rows are exactly those they could have listed — asserted by
   **row count** as well as content, for record-level and organisation scope.
2. Given an operator without the exporter's capability, then the request is 403.
3. Given a request naming personal columns without the additional capability, then it is **refused**;
   omitting them silently would misreport what the operator asked for.
4. Given the additional capability, then the inclusion is audited as its own entry.
5. Given the scope predicate, then it is the same code the list endpoint uses — asserted by a test
   that changes the predicate and observes both paths move together.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this is the milestone's central control
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC5 is the structural assertion that stops the export path drifting from the list
path, which is how an over-broad export happens in practice.

**Risks / edge cases:** AC3's "refuse rather than drop" is a deliberate choice: an operator who
believes they exported addresses and did not will act on incomplete data.

---

### T42.1e — Progress, cancellation and failure `effort:M` · deps: T42.1b

**Goal / why:** a long job needs to say how it is doing, be stoppable, and fail cleanly.

**Personas:** ⚙️ DevOps · 🎨 Admin experience

**Current state:** the export is synchronous, so none of this exists. The queue and worker do
(`src/lib/queue/queues.ts`, `src/worker.ts`), and eight queues already follow the conventions.

**Target state:** progress updated at a bounded cadence, a cancel action that stops the job and
removes partial output, and a failure that records a reason the requester can read.

**Affected files (likely):** `src/services/export/export.service.ts`, `src/worker.ts`,
`src/routes/admin/`.

**Sub-tasks:**

- [ ] Progress written at a bounded cadence, not per row.
- [ ] Cancellation checked between batches; partial output removed.
- [ ] Failure recorded with a reason visible to the requester and a redacted detail for ops.
- [ ] A stuck job detected and failed rather than left running.

**Acceptance Criteria (AC):**

1. Given a running export, then progress advances and is readable by the requester.
2. Given a cancellation, then the job stops within one batch and any partial output is removed.
3. Given a failure, then the reason is visible to the requester and no partial file is downloadable.
4. Given progress updates, then they are bounded in frequency — asserted by counting writes on a large
   job.
5. Given a job that exceeds its time budget, then it is failed with a reason rather than left running.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC4 prevents the naive per-row progress write, which turns an export into a write
storm.

**Risks / edge cases:** cancellation between batches is the only safe point; cancelling mid-write
leaves a partial file that AC2 must remove.

---

### T42.1f — Audit and the retention of generated files `effort:M` · deps: T42.1d, T42.0a

**Goal / why:** generated files full of personal data sitting in storage indefinitely is its own
compliance problem, and an export nobody can account for afterwards is worse than no export.

**Personas:** 🔒 Security · 💰 Finance · ⚙️ DevOps

**Current state:** `src/services/audit/audit.service.ts` records admin actions as **ids only, never
values**, which is the right discipline and is exactly what an export audit needs — the entry records
what was exported, not the data.

**Target state:** an audit entry on request, on completion and on download, recording requester,
entity, filters, row count and whether personal columns were included; and a retention job deleting
expired files and following the M37 classification for the job record itself.

**Affected files (likely):** `src/services/audit/audit.service.ts`,
`src/services/export/export.service.ts`, `src/services/retention/` (M37), `src/worker.ts`,
`docs/production-checklist.md`.

**Sub-tasks:**

- [ ] Three audit points with their distinct actions.
- [ ] Row count and personal-column flag on the entry.
- [ ] Retention job deleting expired files; the link stops resolving.
- [ ] Job record classified per M37.
- [ ] The reason field, if T42.0a requires one.

**Acceptance Criteria (AC):**

1. Given every export, then audit rows exist for request, completion and each download.
2. Given the audit entry, then it records the row count and whether personal columns were included —
   and contains **no exported values**.
3. Given an expired export file, then the retention job deletes it and the link no longer resolves.
4. Given the retention job run twice, then nothing further changes.
5. Given the T42.0a reason requirement, then it is enforced and recorded, or explicitly not required.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Documented in the production checklist
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC2's "no exported values" is a leak test — assert against an entry for an export of a
recognisable value.

**Risks / edge cases:** the audit must not become a second copy of the data it is auditing.

---

### T42.1g — Migrate the submissions export `effort:S` · deps: T42.1b

**Goal / why:** one mechanism. A second export path will diverge, and this one is small enough to move
cleanly.

**Personas:** 🌐 API · 🧪 QA

**Current state:** `exportFormSubmissionsCsv(formId)` returns `{ filename, content }` synchronously,
with fixed contact columns followed by one column per form field in definition order, cells from the
stored `valuesJson` snapshot.

**Target state:** a registered exporter producing **byte-identical** output, with the synchronous
path retired.

**Affected files (likely):** `src/services/form/csv-export.ts`,
new `src/services/export/definitions/submissions.export.ts`, `src/routes/admin/submissions.routes.ts`.

**Sub-tasks:**

- [ ] Exporter definition reproducing the current columns and ordering exactly.
- [ ] Byte-identical output asserted against a fixture captured before the change.
- [ ] Retire the synchronous path and its route behaviour, versioned deliberately if it changes.

**Acceptance Criteria (AC):**

1. Given the migrated export, then its output is **byte-identical** to the current implementation for
   the same form — asserted against a pre-change fixture.
2. Given a form with a multi-value field, then the `"; "` join behaviour is preserved.
3. Given the old synchronous path, then it is removed rather than left alongside.
4. Given the existing route's consumers, then any change in shape is deliberate and documented.
5. Every export is a job (D42.2), including this one.
6. Given the pre-existing submissions-export URL, then it still returns a FILE for payloads that
   complete inside the short wait window — an integration that always got a file keeps getting one.
7. Given a payload that does not complete in the window, then the response is the job and the caller
   polls; the request never hangs to the timeout as it does today.
8. Given a form large enough to exceed the old synchronous path, then the export now completes — the
   behaviour change is the point, and the test uses a corpus that would have timed out.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** capture the fixture **before** touching anything.

**Risks / edge cases:** the export becoming asynchronous is a real UX change for whoever uses it
today; decide whether the route waits or returns a job.

---

### T42.1h — Filters from the admin grid and saved views `effort:M` · deps: T42.1a

**Goal / why:** **not named concretely in #85** — the precedent's `withElectors()` is the idea:
an export should produce exactly what the operator is looking at, using the filters they already set.

**Personas:** 🎨 Admin experience · 🗄️ Data

**Current state:** `src/services/admin/saved-view.service.ts` already stores an operator's filter sets
per resource, with defaults, and `src/services/admin-search/` defines per-entity search. Neither is
reachable from an export, because no export exists.

**Target state:** an export request takes either an explicit filter set or a saved view id, and the
exporter's query applies the **same** filters the list endpoint would. The exported row count matches
what the grid showed.

**Affected files (likely):** `src/services/export/export.service.ts`,
`src/services/admin/saved-view.service.ts`, `src/services/admin-search/`, `src/routes/admin/`.

**Sub-tasks:**

- [ ] Accept a saved-view id or an explicit filter set.
- [ ] Reuse the list path's filter application, not a parallel implementation.
- [ ] Record the resolved filters on the job so the file is explainable later.
- [ ] Refuse a saved view belonging to another operator.

**Acceptance Criteria (AC):**

1. Given a saved view, then the export contains exactly the rows the list endpoint returns for it —
   asserted by row count and by content.
2. Given an explicit filter set, then the same holds.
3. Given a saved view belonging to another operator, then the export is refused.
4. Given a completed job, then the filters it ran with are recorded on it.
5. Given a filter the list path supports, then the export supports it without a second implementation
   — asserted by adding a filter in a test and observing both.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC5 is the same structural assertion as T42.1d AC5 and for the same reason.

**Risks / edge cases:** a second filter implementation for export is the obvious shortcut and it
guarantees the file and the grid eventually disagree.

---

### T42.2a — The importer contract and defensive parsing `effort:L` · deps: T42.1a

**Goal / why:** the definition, and the parser that turns a human's spreadsheet into rows without
trusting any of it.

**Personas:** 🗄️ Data · 🔒 Security · 🧪 QA

**Current state:** nothing. `src/services/admin-bulk/` operates on selections of existing rows with
fixed operations, not on file-supplied data.

**Target state:** an importer definition declaring key, capability, expected columns with types, a
row validator, a **match rule** identifying an existing record, and the write operation — with the
column set **mirroring the exporter's** so a round trip is symmetric. A parser handling CSV and XLSX
with encoding detection, header mapping, explicit cell-type coercion and no reliance on the
spreadsheet library's guesses.

**Affected files (likely):** new `src/services/import/{define,registry,types,parser}.ts`,
`prisma/schema.prisma` + migration.

**Sub-tasks:**

- [ ] Importer contract and registry with boot-time guards.
- [ ] Column set derived from or checked against the paired exporter's.
- [ ] CSV and XLSX parsing with explicit encoding handling.
- [ ] Header mapping, including a documented rule for extra and missing columns.
- [ ] Explicit cell-type coercion — dates and numbers parsed by us, never by the library's guess.
- [ ] Match rule as part of the definition, driving idempotency.

**Acceptance Criteria (AC):**

1. Given an importer and its paired exporter, then their column sets agree — asserted, so a round trip
   cannot silently break.
2. Given a file in a non-UTF-8 encoding, then it is detected and decoded correctly or refused with a
   keyed reason — never mojibake.
3. Given a cell a spreadsheet would coerce — a leading-zero code, a date-like string, a large number —
   then our parser produces the declared type and the original text is preserved where it matters.
4. Given extra columns in the file, then the documented rule applies; given missing required columns,
   then the file is refused before any row is processed.
5. Given a registered importer, then boot-time guards catch a duplicate key, an unknown capability and
   a column without a declared type.
6. Given the match rule, then it is part of the definition and is what T42.2c uses for idempotency.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC3 needs real fixtures — a product reference like `00123`, a value like `1-2`, and a
large numeric id are the three classics.

**Risks / edge cases:** Excel's helpful coercion is the single most common source of silent data
corruption in imports. Parsing by declared type rather than by inference is the whole defence.

---

### T42.2b — The preview phase `effort:M` · deps: T42.2a

**Goal / why:** the phase that makes the most dangerous endpoint in the back office survivable — and
the one the precedent does not have at all.

**Personas:** 🎨 Admin experience · 🔒 Security · 🧪 QA

**Current state:** no import. The precedent's `array()` writes each row as it reads it, so an operator
discovers what a file does by running it against production data.

**Target state:** validate-and-preview producing counts of creates, updates, skips and errors plus a
sample of each, writing **nothing**. The operator then confirms explicitly to apply.

**Affected files (likely):** `src/services/import/import.service.ts`, `src/routes/admin/`.

**Sub-tasks:**

- [ ] Preview computing the outcome per row without writing.
- [ ] Counts and a bounded sample of each category.
- [ ] A preview token tying the confirmation to the previewed file, so what is applied is what was
      shown.
- [ ] Preview expiry, so a stale preview cannot be applied against changed data.

**Acceptance Criteria (AC):**

1. Given a file with valid and invalid rows in preview mode, then **nothing is written** — asserted
   against a full row-count snapshot of every table the importer can touch, not only the target one.
2. Given the preview, then it reports creates, updates, skips and errors with a sample of each.
3. Given an apply confirming a preview, then the file applied is the file previewed — asserted by
   attempting to apply a different file with the same token.
4. Given an expired preview, then applying it is refused and a fresh preview is required.
5. Given the underlying data changed since the preview, then the documented behaviour applies and the
   operator is not silently shown stale counts.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 must snapshot **every** table the importer could reach, because the failure this
guards against is a preview that writes somewhere unexpected — an audit row, a history entry, a
cached lookup.

**Risks / edge cases:** "preview writes nothing" is easy to violate accidentally through a helper that
creates a missing related record on the way. AC1's broad snapshot is what catches it.

---

### T42.2c — The apply phase and the failure policy `effort:L` · deps: T42.2b

**Goal / why:** applying the file, with a failure policy that was chosen rather than inherited, and no
third accidental behaviour.

**Personas:** 🗄️ Data · 🔒 Security · ⚙️ DevOps

**Current state:** none. The precedent has exactly one behaviour — write each valid row, count the
rest — and no way to ask for anything else.

**Target state:** two explicit modes. **All-or-nothing**: one bad row aborts everything and the
database is provably unchanged. **Best-effort**: valid rows apply, failures are reported, and the
counts reconcile exactly with what changed. Batched, resumable and progress-reporting, with rows
outside the operator's scope **refused** rather than skipped.

**Affected files (likely):** `src/services/import/import.service.ts`, `src/worker.ts`,
`src/services/auth/` (scope), `prisma/`.

**Sub-tasks:**

- [ ] All-or-nothing mode with a transactional boundary that genuinely covers the run.
- [ ] Best-effort mode with per-row isolation.
- [ ] Batched application with resumability and progress.
- [ ] Scope check per row that **refuses and reports**, never skips.
- [ ] Idempotency through the match rule.

**Acceptance Criteria (AC):**

1. Given all-or-nothing mode and one invalid row, then no row is applied — asserted by confirming the
   database is unchanged, not by trusting the reported status.
2. Given best-effort mode, then valid rows apply, invalid rows are reported, and the counts reconcile
   **exactly** with what changed.
3. Given a re-upload of an already-applied file, then the match rule makes it idempotent and no
   duplicate is created.
4. Given an interrupted apply, then it resumes without reapplying completed batches and without
   leaving inconsistent state.
5. Given a row outside the operator's scope, then it is **refused and reported** — asserted
   explicitly, because a silent skip reports a successful import that did less than it said.
6. Given a very large file, then it applies in bounded batches with progress and without exhausting
   memory.
7. Given the mode not specified, then the safer mode applies — there is no third, accidental
   behaviour.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this writes production data from a file
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC5 is the precedent's documented bug and deserves its own named test.

**Risks / edge cases:** all-or-nothing across a very large file is a long transaction, which has its
own cost. The batching and the transactional boundary interact and the interaction should be decided
in this task, not discovered.

---

### T42.2d — Per-row failures and the correctable report `effort:M` · deps: T42.2c

**Goal / why:** the failure ergonomics matter more than the happy path. An operator with a thousand-row
file and eleven failures needs to fix eleven rows, not the file.

**Personas:** 🎨 Admin experience · 🧪 QA

**Current state:** none. The precedent's failure record carries `row_number`, `title`, the `errors`
and the offending row's own `data` — the last of which is the good part and the reason its report can
be acted on.

**Target state:** a row-error record with row number, column, offending value and a **keyed** reason,
plus the original row; and a downloadable report in the input format that can be corrected and
re-uploaded without restructuring.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/import/import.service.ts`, `src/services/export/` (report generation),
`src/routes/admin/`.

**Sub-tasks:**

- [ ] Row-error model with number, column, value, keyed reason and the original row.
- [ ] Reason keys localised through the i18n catalog.
- [ ] Report download in the input format, with an added reason column.
- [ ] The report is itself re-uploadable after correction.
- [ ] Bound the number of stored errors per job, with a documented behaviour past the bound.

**Acceptance Criteria (AC):**

1. Given a failed row, then its number, column, value and keyed reason are recorded.
2. Given a failure report download, then it is in the input format and can be corrected and
   re-uploaded **without restructuring** — asserted by actually doing so in the test.
3. Given a localised operator, then the reasons render in their language.
4. Given a file where every row fails, then the stored errors are bounded and the behaviour past the
   bound is documented and reported.
5. Given the report, then it contains no data the operator did not already supply.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC2 as a genuine correct-and-re-upload cycle
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 is the whole task expressed as one test: download the report, fix a value,
re-upload, expect success.

**Risks / edge cases:** a report that is not re-uploadable is a log file with extra steps.

---

### T42.2e — Change history and the touched-record ledger `effort:M` · deps: T42.2c

**Goal / why:** **the precedent's best idea.** `data_trader_relations` links a job to every record it
touched, which is what turns "reversible in principle" into a query.

**Personas:** 🗄️ Data · 🔒 Security

**Current state:** M37 T37.1 provides field-level change history with an actor. Nothing correlates a
set of changes to the job that caused them.

**Target state:** every record an import creates or changes gets a change-history entry attributed to
the importing operator **and correlated to the job**; and the job carries a ledger of the records it
touched, so "what did job 412 do" is answerable without scanning history by timestamp.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/import/import.service.ts`, `src/services/history/` (M37),
`src/routes/admin/`.

**Sub-tasks:**

- [ ] Job correlation id on every change-history batch the import produces.
- [ ] Touched-record ledger on the job, polymorphic across entities.
- [ ] An endpoint listing what a job touched.
- [ ] Record whether each was a create or an update, since reversal differs.
- [ ] Retention consistent with M37's classification.

**Acceptance Criteria (AC):**

1. Given an applied import, then every affected record has a change-history entry attributed to the
   operator and correlated to the job.
2. Given a job, then the records it touched are listable in one indexed query.
3. Given a record, then it is marked created or updated by that job.
4. Given a best-effort import, then only the records that actually changed appear in the ledger.
5. Given the ledger, then it is retained per the M37 classification alongside the history it points at.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC4 is the one a naive implementation fails — recording an intent to change rather
than a change.

**Risks / edge cases:** this ledger grows with the largest imports. Its index strategy is a design
decision, like M37 T37.1a's.

---

### T42.2f — Hostile-file handling `effort:M` · deps: T42.2a

**Goal / why:** an endpoint that accepts a file from a human and writes to production data is the
highest-risk surface in the back office. The precedent hands the file straight to the spreadsheet
library.

**Personas:** 🔒 Security · ⚙️ DevOps

**Current state:** M36's upload policies provide size and type bounds for media. Nothing applies them
to an import file, because there is no import.

**Target state:** the file bounded by an M36 upload policy before parsing; archive-based formats
guarded against decompression bombs; cell size bounded; formula characters neutralised on the way in
as well as out; and every malformed case failing with a keyed error and **no partial write**.

**Affected files (likely):** `src/services/import/parser.ts`,
`src/services/media/upload-policy.service.ts`, `src/routes/admin/`.

**Sub-tasks:**

- [ ] Size and MIME bounds through an M36 policy, enforced before parsing.
- [ ] Decompression-ratio and entry-count guard for XLSX.
- [ ] Per-cell and per-row size bounds.
- [ ] Formula-character neutralisation on ingest.
- [ ] Rate limiting on the upload endpoint.
- [ ] Every malformed case mapped to a keyed error.

**Acceptance Criteria (AC):**

1. Given a file exceeding the policy's size or type bounds, then it is rejected **before** parsing.
2. Given an archive with an extreme decompression ratio, then it is rejected without being expanded.
3. Given an enormous single cell, then it is rejected rather than buffered.
4. Given a cell beginning with a formula character, then it is neutralised on ingest and cannot
   propagate to an exported file.
5. Given a malformed file — wrong encoding, mismatched columns, truncated archive — then it fails with
   a keyed error and no partial write.
6. Given the upload endpoint, then it is rate-limited per operator.
7. Given any rejection, then no file is retained beyond what the policy allows.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, with fixtures for each hostile case
- [ ] Green gate; 🔒 **security cleared**; docs updated; no AI trace

**Test notes:** commit the hostile fixtures. A zip bomb and an oversized cell are small files and
belong in the repository.

**Risks / edge cases:** AC4's ingest-side neutralisation matters because an imported value is later
exported, and a formula that survives the round trip attacks whoever opens the export.

---

### T42.3a — The customer exporter `effort:M` · deps: T42.1d, T42.1h

**Goal / why:** the most-requested export and the most sensitive one.

**Personas:** 🗄️ Data · 🔒 Security · 🎨 Admin experience

**Current state:** no customer export. Profile fields will include the dynamic ones from M34 T34.5,
and consent state lives on `NewsletterSubscriber` with its own status and source.

**Target state:** profile fields including dynamic ones, consent state, order counts and totals — with
every personal column declared and gated by T42.1d's additional capability.

**Affected files (likely):** new `src/services/export/definitions/customers.export.ts`,
`src/services/user/admin-user.service.ts`, `src/services/newsletter/`.

**Sub-tasks:**

- [ ] Column set including M34 T34.5 dynamic fields.
- [ ] Consent state per the newsletter model.
- [ ] Aggregates — order count and total — computed without an N+1.
- [ ] Personal columns declared per T42.0a's classification.

**Acceptance Criteria (AC):**

1. Given the export without the personal-column capability, then personal columns are absent and the
   export still succeeds with the remaining columns.
2. Given a customer with dynamic profile fields, then they appear as columns with their labels.
3. Given consent state, then it reflects the newsletter record including unsubscribed customers.
4. Given the aggregates, then they are computed in the streaming query without an N+1 — asserted by
   query count.
5. Given a scoped operator, then only customers in scope are exported, asserted by row count.
6. Given a download link for a generated file, then it stops working when the file is purged, and the
   refusal says the file expired rather than that it never existed (D42.3).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; docs updated; no AI trace

**Test notes:** AC4 by query count is the practical way to keep a streaming export streaming.

**Risks / edge cases:** aggregates are where a streaming export quietly becomes an N+1 and the flat
memory guarantee survives while the runtime does not.

---

### T42.3b — The order exporter `effort:M` · deps: T42.1d

**Goal / why:** the finance reconciliation tool, in two shapes because the two questions are
different.

**Personas:** 💰 Finance · 🗄️ Data

**Current state:** no order export. The order carries frozen totals, `taxBreakdown`, per-line
net/tax/class and the payment reference — everything the export needs is already snapshotted.

**Target state:** a header-level variant, one row per order, and a line-level variant, one row per
line, sharing a column vocabulary. Totals and tax figures reconcile with the tax report for the same
period.

**Affected files (likely):** new `src/services/export/definitions/orders.export.ts`,
`src/services/order/order-read.service.ts`, `src/services/reports/tax-report.service.ts`.

**Sub-tasks:**

- [ ] Header variant: totals, tax breakdown, state, shipping, payment reference.
- [ ] Line variant: per-line net, tax, class and kind.
- [ ] Figures read from the order's **frozen** snapshot, never recomputed live.
- [ ] Reconciliation test against the tax report.

**Acceptance Criteria (AC):**

1. Given the order export for a period, then its totals and tax figures reconcile with the tax report
   for the same period.
2. Given both variants for the same orders, then the line variant's figures sum to the header
   variant's, to the cent.
3. Given an order placed before M29 T29.14 with null line splits, then the export reports them as
   empty rather than deriving a figure.
4. Given the tax breakdown, then each component appears with its label and amount.
5. Given a scoped operator, then only orders in scope are exported, asserted by row count.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1 is what makes this the reconciliation tool rather than a spreadsheet of
approximations.

**Risks / edge cases:** AC3 is the same honesty rule as M40 T40.2d — report the gap, do not invent a
figure.

---

### T42.3c — The price exporter and the round-trip column contract `effort:M` · deps: T42.1b

**Goal / why:** half of the one round trip in scope, and the half that decides whether the other half
can work.

**Personas:** 💰 Finance · 🗄️ Data

**Current state:** prices live across `src/services/catalog/price.service.ts` and
`entry-price-admin.service.ts`, resolved through price lists and customer groups. There is no export.

**Target state:** an export whose columns are **exactly** the price importer's expected columns —
product reference, price-list key, currency, amount in minor units — so the file needs no
restructuring to go back.

**Affected files (likely):** new `src/services/export/definitions/prices.export.ts`,
`src/services/catalog/price.service.ts`.

**Sub-tasks:**

- [ ] Column set defined once and shared with the importer.
- [ ] Amounts in **minor units**, not a formatted decimal, so a spreadsheet cannot reformat them.
- [ ] Currency and price-list key as explicit columns.
- [ ] Product reference as the stable match key.

**Acceptance Criteria (AC):**

1. Given the price export, then its columns are exactly the importer's expected columns — asserted
   against the shared definition.
2. Given an amount, then it is exported in minor units and survives a spreadsheet round trip
   unchanged — asserted with values a spreadsheet would reformat.
3. Given several price lists, then each combination appears as its own row with its list key.
4. Given a product with no price in a list, then the documented representation applies rather than a
   blank that means two things.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 is the money-in-spreadsheets trap made testable.

**Risks / edge cases:** exporting a formatted decimal is friendlier to read and is how the round trip
breaks. Minor units, and let the panel format for display.

---

### T42.3d — The price importer `effort:L` · deps: T42.3c, T42.2c

**Goal / why:** the one importer in scope, and the one the precedent proved was worth the most.

**Personas:** 💰 Finance · 🔒 Security · 🎨 Admin experience

**Current state:** repricing means editing each product by hand.

**Target state:** matched on product reference and price-list key; validating currency, minor units
and non-negative amounts; refusing rows outside the operator's scope; and producing a preview showing
the old **and** the new price for every affected row — including the **resolved** effect through price
lists, customer groups and campaigns, not just the stored figure.

**Affected files (likely):** new `src/services/import/definitions/prices.import.ts`,
`src/services/catalog/price.service.ts`, `src/services/catalog/entry-price-admin.service.ts`.

**Sub-tasks:**

- [ ] Match rule on reference plus price-list key.
- [ ] Validation: currency exists, amount is a non-negative integer in the currency's minor unit.
- [ ] Preview showing old versus new, and the **resolved** effect per affected buyer context.
- [ ] Scope enforcement refusing rather than skipping.
- [ ] Change history per affected price, correlated to the job.
- [ ] Cache invalidation so resolved prices reflect the change immediately.

**Acceptance Criteria (AC):**

1. Given a price export re-imported **unmodified**, then no record changes and the preview reports
   zero updates — the round trip is provably lossless.
2. Given a changed amount, then the preview shows old and new for each affected row, and applying
   updates exactly those rows with change history recorded.
3. Given a negative amount, a wrong currency or an unknown product reference, then each is reported
   per row with a keyed reason, and in all-or-nothing mode nothing applies.
4. Given a row touching a product outside the operator's scope, then it is **refused**, not skipped,
   and the refusal is reported.
5. Given an applied import, then resolved prices reflect the change immediately, including through
   price lists and customer groups.
6. Given the preview, then it shows the resolved effect, not only the stored figure — asserted for a
   product whose resolved price differs from its stored one.
7. Given a currency with a non-2-decimal minor unit, then amounts validate against **that** currency's
   minor unit.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 as the headline round-trip test
- [ ] Green gate; 🔒 **security cleared** — this changes prices in bulk
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 catches most bugs at once. If it fails, formatting or coercion is corrupting
values somewhere in the pair.

**Risks / edge cases:** AC6 is the one an operator will be surprised by. A stored price change that
is overridden by a campaign produces no visible effect, and a preview that does not say so is
misleading.

---

## Notifications sweep (🔔)

| Trigger                          | To the operator                                  | To ops                                       | Task   |
| -------------------------------- | ------------------------------------------------ | -------------------------------------------- | ------ |
| Export completed                 | Your export is ready, with the link              | —                                            | T42.1e |
| Export failed                    | Failed, with the reason                          | Failure detail                               | T42.1e |
| Import preview ready             | Ready to review, with the counts                 | —                                            | T42.2b |
| Import applied                   | Applied, with counts and the failure-report link | —                                            | T42.2c |
| Import failed wholesale          | Failed, with the reason                          | Failure detail                               | T42.2c |
| Export file expiring             | —                                                | — (routine; the retention job just runs)     | T42.1f |
| Personal-column export performed | —                                                | Ops record — a bulk personal-data disclosure | T42.1f |

**Explicit "no notification" decisions:** progress updates (polled, not pushed); a single failed row
(it is in the report); the retention job deleting expired files.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-42.1 — Scheduled recurring exports to an external destination:** explicitly deferred by #88.
  Once a job is a record with a definition, running it on a schedule and dropping the file on SFTP or
  a bucket is a small addition · target M42 follow-up · effort M.
- **IDEA-42.2 — Import rollback:** T42.2e's touched-record ledger plus M37's field-level history make
  a genuine undo possible, not merely "reversible in principle" · target M42 follow-up · effort L.
- **IDEA-42.3 — More importers:** customers, and content entries for a white-label migration. The
  engine supports them; each is a definition · target M42 follow-up · effort M each.
- **IDEA-42.4 — Import templates:** a downloadable empty file with the right columns and an example
  row, generated from the importer definition · target M42 follow-up · effort S.
- **IDEA-42.5 — Scaffolding commands:** the precedent has `MakeExporterCommand` and
  `MakeImporterCommand`. Worth having once there are more than a handful · target M42 follow-up ·
  effort S.
- **IDEA-42.6 — Export as a saved-view action:** surface "export this view" directly on the grid,
  which is what T42.1h makes possible · target M32 · effort S.
- **IDEA-42.7 — Column-set presets per exporter:** an operator saves "the three columns I always
  need" rather than taking every column each time · target M42 follow-up · effort S.
- **IDEA-42.8 — JSON and JSONL formats:** for a developer consuming an export programmatically, and
  for a migration where a spreadsheet's coercion is exactly what you do not want · target M42
  follow-up · effort S.
- **IDEA-42.9 — Import from a URL:** for a migration where the source is a large file already hosted
  somewhere, avoiding a browser upload · target M42 follow-up · effort M.
- **IDEA-42.10 — Export quota per operator:** a cap on rows exported per period, which is a real
  control on the largest disclosure surface in the system · target M42 follow-up · effort S.

## Decisions taken

### D42.1 — ONE job table with a direction, not two.

The precedent chose one and it is right for the reason the two tables would share almost everything:
an import and an export are both a long-running, resumable, auditable transfer with a file, a status,
a progress figure, a row count and an error report. Two tables means two schedulers, two status
vocabularies that drift, and two places to remember when retention or scope changes.

`TransferJob(direction: IMPORT | EXPORT, ...)`. The direction is an enum column, never a boolean —
`isImport: false` reads as "not an import" rather than "an export", and a third direction later
(a sync, a migration) would have nowhere to go.

**Folded into:** T42.1a AC7-AC8.

### D42.2 — Every export is a job. The synchronous submissions export becomes a job too, with a redirect.

Making every export a job is cleaner and it does change an existing user-facing behaviour, which is
why it needs deciding rather than assuming. It is worth the change: the current synchronous path has
no bound, so a form that grows past whatever the request timeout is stops working with no warning and
no way back. "Small enough today" is not a property anybody maintains.

The migration keeps the old URL working: it enqueues, waits briefly for the common small case, and
returns the file directly if the job finished inside that window — otherwise it returns the job so the
caller can poll. An existing integration that always got a file keeps getting one for the sizes it
always had, and stops breaking for the sizes it never handled.

**Folded into:** T42.1g AC6-AC9.

### D42.3 — A generated file containing personal data is purgeable at 7 days, and the classification lives in M37's registry.

This has real compliance weight, so the reasoning is stated rather than the number alone. A generated
export is a **copy** of personal data, sitting on storage, reachable by whoever holds its link. Its
whole purpose is to be collected once. Keeping it is not caution, it is a second copy of a subject's
data that nobody is watching — exactly the asset an attacker prefers over the database.

Seven days from generation, purged whether collected or not, with the window as a setting. The job
ROW survives the file and records that it was purged: the evidence that an export happened is an audit
fact and outlives the data it produced.

**Amended 2026-09-01, and the amendment matters.** The sentence here used to read "classified
`purgeable` in `src/services/retention/policy.ts`". Taken literally that files `TransferJob` as
purgeable — and `policy.ts` classifies MODELS, so a purgeable model registers a `PURGE_JOB`, and purge
jobs call `deleteMany`. It would delete the evidence of every bulk disclosure the instance has ever
made: the exact opposite of the paragraph above it.

So, precisely: **the ROW is `retained`** in `policy.ts`, with the reason spelled out beside it, and the
**FILE is purged at seven days** by the transfer-file sweep, with `file_purged_at` recording that it
happened. The intent was always the second reading; the original wording was written before anyone
had looked at that file's shape, and the M42 lane caught it rather than implementing it.

One consequence to carry into T42.1f: `retentionReport()` models "delete rows older than N", and a
sweep that deletes OBJECTS while keeping rows is a shape M37's registry does not describe. Either
widen the registry with an artifact-purge concept or put the sweep beside it with a comment naming the
gap — but do not let the report claim completeness it does not have.

**Folded into:** T42.0a AC5-AC7, T42.3a AC7.

### D42.4 — The rest of the disclosure policy, settled on best practice.

D42.3 answered the retention half of T42.0a. This answers the other three sub-decisions, under the
owner's standing instruction that compliance items proceed on best practice and are implemented
fully. **The owner authorises the engineering here, not the legal validity** — the same posture as
M40's invoicing.

> **Superseded 2026-09-02: the owner has closed T42.0a (#351).** The reservation above was that the
> gate stayed formally open pending a legal opinion this project was not seeking. It is not being
> sought: the policy as built and recorded — D42.3, D42.4, D42.5 and D42.7 — is the answer, and every
> acceptance criterion T42.0a set was implemented against it rather than against a guess. The
> sentence is corrected rather than deleted, because a reason left standing after its decision has
> changed is how a stale justification outlives the thing it justified.

**The permission split is two capabilities, not one.** A base `<entity>:export` says an operator may
take this entity; a separate personal-data capability says they may take the columns that identify a
person. Two capabilities exist because the common case — an operator exporting orders to reconcile a
spreadsheet — does not need names and addresses, and giving it them by default is how a routine task
becomes a disclosure. Requesting personal columns without the second capability is **refused**, never
silently narrowed (T42.1d AC3): an operator who believes they exported a full dataset and did not is
worse off than one who was told no.

**A personal-column export requires a stated reason, recorded in the audit entry.** A non-personal
export does not. The asymmetry is the point: accountability under Art. 5(2) means a supervisory
authority asking _why was this taken_ has an answer that exists, and Art. 30's record of processing is
built from exactly this. Requiring a reason for every CSV of product SKUs would be friction that
teaches operators to type "export" in the box, which is worse than not asking.

**Credential- and secret-bearing models are simply not exportable.** No exporter is registered for
password hashes, TOTP secrets, recovery codes, session and refresh tokens, WebAuthn credentials, API
and webhook secrets, or payment instrument data. This is a registration-time refusal rather than a
column filter, because a column filter is a thing somebody can widen. It reuses the never-send rule
already settled for provider egress rather than writing a second list.

**What this binds:** T42.0a AC1 (T42.1d written against a policy), AC3 (no exporter for a
non-exportable entity), AC4 (the audit entry carries the reason or explicitly does not).

**Corrected 2026-09-01: the second capability as first written was UNREACHABLE.** This decision
said a per-entity sub-resource permission — `users.personal.export` — following the
`order_desk.discounts` precedent. The precedent is right and the segment-wise reasoning is right, but
the decision was written against the PERMISSION layer while the runtime reads the CAPABILITY layer:
`resolvePermissions` is `permissionsForCapabilities(resolveCapabilities(userId))`, roles grant the
twenty coarse capabilities and nothing else, and no alias expanded to a three-segment permission. So
no operator could ever hold it, and the personal-column gate was a door with no key. The M42 lane
found it only when an end-to-end test could not construct an operator who held it — **a gate nobody
can pass is indistinguishable from a gate that works, until somebody needs to pass it.**

The fix keeps both layers. A new coarse capability `personal_data:export` expands to `export` on the
three `<entity>.personal` sub-resources — `export` and not MANAGE, for the same reason `audit:read` is
not MANAGE — granted by migration to the two top roles and to nobody else. The fine-grained
per-entity permissions stay in the catalog, so a role that grants permissions directly (T33.2c) can
hold `orders.personal.export` without `users.personal.export`; the coarse capability is the honest
approximation until that exists.

⚠️ It moves two pinned counts in `test/unit/system-roles.test.ts`: developer 27→28, super_admin
25→26.

**And one thing the lane made stronger than this decision asked for, worth keeping:** `ExportColumn`
carries no `personal` field at all. A column names its source model and column, and the personal
question is asked of `personal-data.ts`. _A definition cannot disagree with the map because it cannot
state an opinion._ That is the strongest form of one-source-of-truth — not two lists kept in step by a
test, but one list and no second place to write.

### D42.5 — The generated file is an object key on the job, NOT an `Asset`.

Raised by the M42 lane 2026-09-01 and decided the same day. The breakdown's target state said "output
as a private asset through the M36 storage path". It is wrong, and the third reason below is a bug
rather than a preference.

**The precedent already on `main` is `DataExportRequest`** (#547, the personal-data bundle) — the same
kind of file, generated rather than uploaded, and it carries `objectKey`, `sizeBytes`, `tokenHash`,
`expiresAt` and `collectedAt` while writing straight to storage. `TransferJob` follows it:
`outputObjectKey` + `outputSizeBytes`, written through `getMediaStorage()`, no `Asset`.

**1. T42.1c AC4 becomes structural.** "Not reachable through any public media route" stops depending on
an `isPrivate` flag being set correctly and starts holding because there is no row for `/media/:id` to
resolve. The weaker form of a guarantee is the one a later edit can flip.

**2. M36's one-enforcement-path rule stays honest.** `test/unit/policy-enforcement-meta.test.ts` says
`createAsset` is called from exactly one module — the one that enforces an upload policy — and its
`EXEMPT` map is empty. A file we generated is not an upload and has no policy to enforce against.
Putting a generated-output persist inside `media.service.ts` would keep the test passing while
weakening what it asserts. Writing no `Asset` avoids the question rather than finessing it.

**3. The bug: `acceptUpload` dedupes on content checksum.** `media.service.ts` reuses an existing
`Asset` for identical bytes — by design, and correct for uploads. Two operators exporting the same
filtered view produce byte-identical files, so they would share one `Asset` row. D42.3's seven-day
purge of the first job's file would then silently break the second job's download while its row still
reported READY. An `Asset` is content-addressed; an export is an EVENT that happens to have bytes.
Making one the other is where that failure comes from.

**Retention under this shape is D42.3 exactly**: the purge nulls the key and deletes the object, the
job row survives with its purge recorded, and that an export happened outlives the data it produced.

**Two more things to take from the precedent while following it**: the collection credential is
`tokenHash`, hashed at rest, so a leaked row cannot fetch the file; and the job's `error` field never
carries the exported contents or a database error verbatim — an export's own data must not leak
through the account of what went wrong building it. That second rule does NOT extend to the import
failure report (T42.2d), where echoing a row's offending value back is the point: the operator
supplied it, and a report that will not say which value failed cannot be corrected.

### D42.6 — The formula guard is REVERSIBLE. Ingest deneutralises; egress neutralises. T42.2f AC4's wording is superseded, its purpose is met.

Raised by the M42 lane 2026-09-01, on finding that **T42.2f AC4 and T42.3d AC1 contradict each other
if AC4 is read literally.**

AC4 says formula characters are "neutralised on ingest". Taken at its word that stores `'=SUM(A1)` —
an apostrophe in the operator's actual company name, in the database, that nobody typed. AC1 then
cannot hold: a lossless round trip cannot survive a value the import mutated, and every trip through
the pair would add another apostrophe.

**Where the attack actually lands settles it.** A cell beginning `=`, `+`, `-` or `@` is not dangerous
in this process — it is inert text here. It becomes a formula on the machine of whoever opens the
exported file. So the guard belongs on the way OUT, and `src/lib/spreadsheet/formula-guard.ts`
already implements the pair reversibly, with the conflict named in its own header comment: _"an
escape that only goes one way turns every round trip into a slow accumulation of apostrophes."_

So: **ingest deneutralises** — recovering exactly what the operator meant, including an apostrophe
they typed themselves — **storage holds the true value**, and **egress neutralises**. AC4's stated
purpose, that a formula "cannot propagate to an exported file", is met in full. Its literal wording is
not, and this decision is why.

⚠️ **A reviewer matching words will read AC4 as unmet.** That is expected. The code and the MR say so.

### D42.7 — An import job has TWO files. Input gets its own columns; the failure report reuses the output ones; the preview nonce is NOT `tokenHash`.

Also raised 2026-09-01. `TransferJob` has one output slot — `objectKey`, `sizeBytes`, `fileName`,
`tokenHash`, `expiresAt`, `filePurgedAt` — all describing a generated export, because D42.5 chose
object keys over `Asset` rows before the import half existed. An import has two files and neither is
that one.

**The input file gets `inputObjectKey` + `inputSizeBytes`.** It is the operator's upload, the thing
T42.2b binds a preview to and T42.2f bounds before parsing.

**The failure report reuses the existing output columns.** An import never produces an export file,
so nothing is overloaded, and D42.3's sweep covers the report for free because it already sweeps
`objectKey` by `expiresAt`.

**The input file is purgeable on the SAME window, with its own `inputPurgedAt`.** D42.3's reasoning
transfers exactly: the export's _"whole purpose is to be collected once… keeping it is a second copy
of a subject's data that nobody is watching"_. The input's whole purpose is to be applied once. Its
diagnostic value — _what did they actually upload_ — decays within days, which is the same horizon.
One sweep, one setting, two `*_purged_at` columns; a second window is a knob nobody tunes and a
second thing to get wrong. Purge from the job's TERMINAL state, so an abandoned preview does not sit
for a week after the operator walked away.

**The preview nonce is its own column, never `tokenHash`.** They are different things: `tokenHash` is
a bearer credential — whoever holds it fetches a file — and it is `@unique` across the whole table.
T42.2b's preview token binds an apply to the file that was previewed. Different threat, different
lifetime, and overloading a unique bearer credential with a confirmation nonce is how one becomes the
other.

**D42.1 is NOT affected and there is still ONE job table.** The import half adds columns and side
tables — row errors, the touched-record ledger — not a second job. `TransferJob` already carries
`direction`, the `PREVIEWED` state and the CHECK constraint keeping that state import-only.

## Risks & open questions

**Every question this section carried has been answered.** They are kept with their answers rather
than deleted, because a reader who finds only the answer cannot tell whether the alternative was
considered or never noticed.

1. **Streaming is not optional and the precedent proves it.** `FromCollection` with a cached
   `collection()` is the naive implementation working in development and failing on the first real
   dataset. T42.1b's flat-memory assertion under the performance harness is the gate.
2. **"Preview writes nothing" is easy to violate accidentally.** A helper that creates a missing
   related record on the way is enough. T42.2b AC1's broad row-count snapshot is the defence.
3. **A silent skip is worse than a refusal.** The precedent skips rows the operator may not touch,
   without counting them either way, and reports a successful import. T42.2c AC5 is its named
   counter-test.
4. **Money in spreadsheets corrupts silently.** Minor units on the way out, strict validation on the
   way back, and the lossless round trip as the headline test.
5. **The personal-column list must not be re-enumerated on the exporter definitions.** It is derived
   from `personal-data.ts`, which fails closed — see the ground-that-moved section. A second list is
   the one mistake here that would pass review and diverge quietly.
6. ~~One job table with a direction flag, or two?~~ **Answered: D42.1** — one, with a direction.
7. ~~Should the migrated submissions export stay synchronous for small forms?~~ **Answered: D42.2** —
   no; every export is a job, and the old synchronous route redirects.
8. ~~What is the retention period for generated files containing personal data?~~ **Answered: D42.3** —
   purgeable at 7 days from generation whether collected or not, the window a setting, the
   classification in `retention/policy.ts` so the boot guard covers it, and the JOB ROW surviving the
   purge because _that_ an export happened is an audit fact that outlives the data it produced.
9. ~~The permission split, the recorded reason, and whether any entity is non-exportable?~~
   **Answered: D42.4.**
10. ~~This milestone depends on M33 for scope.~~ **Satisfied** — M33 is 25/25 closed and
    `scoped-tables.ts` is on `main`.

### D42.8 — Attribution is the ledger; history is the eight models that opted in. T42.2e AC1's wording is superseded, its purpose is met.

Raised by the import lane on 2026-09-02, on the same shape as D42.6 — an acceptance criterion whose
purpose is right and whose wording assumes something the system deliberately does not do.

T42.2e AC1 asks that **every** affected record carry a change-history entry. History tracking is
**opt-in** and eight models carry it (D37.1). Most importable models do not, and making them tracked
to satisfy the sentence would reverse D37.1 through the back door: the largest table in the system
would grow by whatever anybody chose to import, which is the exact outcome opt-in exists to prevent.

So an import writes **two** records, and between them AC1's purpose holds everywhere:

- **The touched-record ledger** — model, record id, action — for **every** model. This is what makes
  an import's effects findable and reversible, and it is the record IDEA-42.2's rollback would read.
- **A correlated change-history entry, attributed to the operator**, for the eight tracked models.

An import's effects are attributable and findable for every model. They are attributable
_field by field_ for eight. The MR carries the table, because a reviewer matching AC1's words will
otherwise read it as unmet.

**And the defect this uncovered is the more valuable half.** The engine captured history generically,
addressing a row as `where: { id }`. **Three of the eight tracked models have no `id`** — `Setting`
is keyed by `key`; `RoleAssignment` and `RoleCapability` are composites. A generic read of any of
them returns nothing, so the history simply would not be written: no error, no row, on the model
whose whole tracking rationale is that _a setting changed quietly is the classic cause of an outage
nobody can explain_. `define.ts` now refuses such an importer at boot.

The lane's hand-written list of those three models was wrong on its first run — it had `Setting` and
`RoleCapability` and missed `RoleAssignment` — and the schema-derived test caught it within the
minute. **A hand-written list of models is a claim about the schema, and the schema is the only thing
entitled to make it.** Any lane doing generic by-id reads over tracked models has the same trap.

**`TransferTouchedRecord` is retained**, matching `ChangeRecord`, while the row errors beside it are
purged. The split is content, not provenance: a row error holds lines of an uploaded file and
therefore third parties' data; the ledger holds a model name, a record id and an action. There is
nothing in it to purge on anybody's behalf, and it is the evidence a bad import is reversed from.
Asserted in a test, so the two classes cannot be quietly unified later.
