# M43's deferred tail — export integration, scheduled delivery, returns and claims

> Round 4, lane B. M43 shipped in round 1 with three tasks deliberately deferred, each on
> something that did not exist. All three now exist. This branch finishes the milestone.

| Issue    | Task                        | Was waiting on      | Unblocked by             |
| -------- | --------------------------- | ------------------- | ------------------------ |
| **#397** | T43.3d — export integration | an export engine    | M42's export half (!108) |
| **#396** | T43.3c — scheduled delivery | #397 + a scheduler  | #397 + M41 T41.5a        |
| **#391** | T43.2e — returns and claims | claims not existing | M40                      |

Parents **#90** (T43.2) and **#91** (T43.3) close with it.

---

## T43.3d — a report is an export now, not a renderer (#397)

### What went

`src/services/reports/report-columns.ts` — `reportRowsToCsv` and `csvHeaderFor`. It said so in its
own header: it existed as ONE renderer behind the reports' declared columns "until M42's export
engine lands, at which point T43.3d swaps the renderer and the declaration does not move." This is
that swap. `taxReportToCsv` and `salesReportToCsv` went in round 1; with this, **no report-specific
renderer exists anywhere**, which is the anti-precedent property the milestone was written to buy —
the reference codebase put `handleExport()` on the reporter abstract, and that is how two export
mechanisms end up in one codebase.

It is asserted rather than reviewed. `report-export.test.ts` scans `src/services/reports` for
anything that builds a file — `toCsv`, `csvCell`, a spreadsheet writer, a `*ToCsv` function — and
fails on a hit. "By inspection" was what the breakdown asked for, and by inspection is what rots.

### What replaced it

One adapter, `src/services/reports/report-export.service.ts`, for every report there is or will be.
A report contributes columns and rows; M42 does the rest — the `TransferJob` row, the queue, the
file builder, the object write, the hashed collection token bound to its requester, the seven-day
expiry, the retention sweep and both audit entries. Adding a report still costs a file in
`definitions/` and a line in `registry.ts`, and now costs nothing at all for export.

**A report is deliberately NOT a registered exporter.** `defineExporter` requires a `scope.model`
that `scoped-tables.ts` classifies and a `cursorField` the stream pages on. A report has neither and
cannot honestly invent one: it aggregates several tables at once and its rows are computed rather
than read. Naming a model would put a lie in a definition whose whole purpose is to be checked at
boot. So a report keeps its own narrowing — `resolveScope`, through the same `scopedQuery` every
list path uses — which is not a weaker answer to T42's scope question but the same one.

`ExporterDefinition` and the five existing definitions are untouched, which was deliberate with
M42's import half in flight. The only shared-file change is `run-file.ts`: the ninety lines that
happen to a transfer AFTER its rows are known, extracted from `runExport` so both callers share
them. That extraction happened before the report path was written rather than after, because the way
a copy would have differed is predictable — somebody drops the `finally` that removes the scratch
directory, or stores the token unhashed because it is one line shorter, and neither shows up in a
test of the happy path.

### The two API changes, both documented rather than silent

1. **`GET /admin/reports/:key?format=csv` keeps working and is now an export**, in **D42.2's**
   shape: it enqueues, waits briefly, returns the file if it finished inside the window, and
   otherwise hands back the job to poll at `/admin/exports/jobs/:id`. An integration that has always
   received a CSV keeps receiving one at the sizes it always had, and stops timing out at the sizes
   it never handled. A **heavy** report is never built inline — T43.1d's reasoning is unchanged.

   The wait is not an accident: it is the same mechanism `waitForTransferJob` already provides for
   the submissions export (T42.1g), reused rather than written a second time.

2. **The file's header carries the columns' LABELS**, where the retired writers emitted snake_case
   keys. T43.3d AC2 permits this — "unchanged or the change is documented" — and this is the
   documentation. The **figures are unchanged**: both retired writers are reproduced verbatim in
   `report-export.test.ts` as the pre-change fixture, and the data rows M42's writer produces are
   asserted byte-identical to theirs.

### One change to a report declaration, and why it was necessary

`ReportColumn` gained an optional `source: { model, column }`, and the two personal columns on
`people.customer_value` name theirs. Nothing moved; a column now says where its value came from.

Without it, a report export of customer emails would have skipped the `reason` requirement and the
`TransferPersonalDisclosure` audit entry — a personal-data disclosure through a side door — because
M42 **derives** personal-ness from `personal-data.ts` and would have seen only computed columns.
That is M42's rule applied unchanged: _if a column is person data for erasure, it is person data for
export_, and there is one list rather than three that drift.

`defineReport` now checks the two agree, **in one direction**: a column whose source the map calls
personal MUST be marked, and a report may be stricter than the map but never looser.
`people.customer_value` is stricter — it gates the account id, which the map does not list only
because erasure KEEPS `User.id` as the tombstone every retained record points at.

### New endpoint

`POST /admin/reports/:key/export` — the surface the CSV branch cannot offer: a format, a column
choice and the stated reason a personal column needs. Same window/filter vocabulary as the run
endpoint, validated against the report's own declaration. It is **not a new bundle**: it falls under
**T30.45**, which already claims `/admin/reports`, and that bundle's `extraAcs` were updated.

### Tests

- `src/services/reports/report-export.test.ts` — 13: the retired writers' values reproduced, the
  documented header change, the column translation, the personal derivation, the namespaced job key,
  and the AC5 source scan.
- `test/integration/report-export.test.ts` — 15, against a report registered only in the test, which
  is AC1 stated as a test: the job, csv and xlsx from one declaration, the requester-bound signed
  link, the audit entries, the four personal-column outcomes, **AC4** (a cached report exports
  without a second aggregate, asserted by counting `run` calls), and the run-time grant
  re-resolution in both its forms.
- `test/integration/reports.test.ts` — the CSV branch end to end through the engine, with the job
  row and its audit entries.

---

## T43.3c — a schedule is a standing disclosure with a clock on it (#396)

### The scheduler it reuses, and the data model it does not

M41 T41.5a's mechanism, unchanged: a repeatable `scan` on `notificationReminderQueue` finds what has
come due, CLAIMS each occurrence by inserting against a unique key, and enqueues one job per claim.
This rides that same tick, that same queue and that same worker — a third job name, `report-schedule`,
beside `scan` and `remind`. There is no second scheduler, no second repeatable job and no second
backlog bound.

What a report schedule is **not** is a `NotificationReminder` row, and that is a decision rather than
an omission: a reminder is a customer message and passes through marketing consent, quiet hours and a
frequency cap, none of which should stand between an accountant and the figures they asked for at
seven in the morning. So it reuses the mechanism and not the data model.

### Nothing about permission is stored

`report_schedules` carries no grant, no scope and no capability — asserted over the table's columns,
because a snapshotted grant would look like a harmless denormalisation. Every firing re-resolves:

- **The creator's authority gates the schedule.** Lost the report's permission → the schedule is
  DISABLED, with the reason on the row and a notice sent. It neither keeps delivering nor quietly
  stops.
- **Each recipient's own grants decide what THEY receive**, and this is stricter than AC2 asks for.
  AC2 requires the run to reflect the creator's narrowed scope; this reflects the narrower of the
  two, because a schedule must not become the route by which somebody receives an aggregate they
  could not have run themselves. A recipient who has been demoted is recorded as refused, not sent a
  file.

  The practical reason it has to work this way: M42 binds a download link to the operator who
  requested it, so a single export requested in the creator's name could be collected by nobody but
  the creator. A schedule with three recipients therefore builds three exports, one per recipient.
  The report cache means the aggregate itself is computed once where two recipients' scopes coincide,
  which is the ordinary case.

### The other five decisions

- **A recipient is an ACCOUNT.** There is no address field anywhere on this surface — refused by the
  schema, asserted by attempting one — and an account that cannot run the report is refused as a
  recipient. A bound that is a validation is a bound somebody widens.
- **AC7's duplicate is refused, naming the existing schedule.** A `signature` digest over everything
  that decides what is delivered and to whom, unique per organisation, with the recipients sorted
  into it: the same audience in a different order is the same audience. The name is deliberately not
  in the digest.
- **The clock is the shop's.** `sendAtMinute` is minutes past midnight in `reports_timezone`, not
  UTC — #534 settled that a report's day boundary follows the shop's zone and a schedule has to
  agree with it. An hour's drift is the failure nobody attributes to the right cause.
- **The window ends YESTERDAY.** A report delivered at 07:00 that included today would carry seven
  hours of a day still in progress, so Monday's copy would differ from the same report opened on
  Tuesday. A closed period is also the one the cache can hold indefinitely (T43.1c).
- **`dayOfMonth` caps at 28**, in the schema and in a database CHECK constraint. A schedule set to
  the 31st would silently skip February, and a report that did not arrive is the kind of absence
  nobody notices until the quarter is being closed. The cadence↔day constraints are in the database
  as well as the service, because a seed, a fixture and an import do not come through the service.

### AC5 — a failure costs one delivery, never the schedule

`nextRunAt` is advanced by the SWEEP, before the firing runs, so nothing in the send path can stop
the cadence — and a firing that reached nobody is a row with its reason plus an ops notice, not a gap
in a sequence.

### Migration and shared-file notes

- `20260901450000_m43_report_schedules` — three tables, one enum, three CHECK constraints. **Named to
  sort AFTER M44's `2026090144xxxx`,** which merged first; it adds only new tables and depends on
  nothing of M44's.
- The three new models reach `personal-data.ts`, `retention/policy.ts` and `scoped-tables.ts`.
- `registry.test.ts`'s pinned event count: **98 → 101**, counted by executing the registry on this
  branch rather than by adding 3. The assertion arrived written three times over; collapsed to one.
- Two `_meta` exemptions recorded with their reasons: the schedule list and its run history are not
  `defineListContract` list views, and three repository reads are keyed, service-checked or a sweep.

### New endpoints — bundle T30.125

Seven, on `src/routes/admin/report-schedules.routes.ts`: list, create, read, rewrite, enable/disable,
delete, and the firing history. Ids 126–129 reserved whole in `RESERVED_BY_ANOTHER_LANE`.

### Tests

- `src/services/reports/schedule-cadence.test.ts` — 10: the wall-clock time in the shop's zone across
  a DST change, strictly-after so a finished run cannot re-arm itself, the weekday and the 28th, and
  the window that ends yesterday.
- `test/integration/report-schedules.test.ts` — 22: the seven endpoints, the no-address bound, the
  duplicate refusal, CONCURRENT sweeps claiming once, the delivery that links an export and embeds no
  figures, and the four standing-disclosure outcomes.

  The concurrency case is a correction. The first version swept twice in sequence and asserted one
  run — which passed with the unique-key claim removed, because the first sweep advances `nextRunAt`
  and the second sweep then sees nothing due. The guard was never exercised. `Promise.all` of two
  sweeps exercises it, and fails without it.

---

## T43.2e — returns reported without being approximated (#391)

### Two definitions, because there are two honest grains

`commerce.returns_by_reason` and `commerce.returns_by_product`. The task asks for volume and value
"by reason and by product", and those are not one row set — a single report whose columns changed
with a `groupBy` filter would be two reports pretending to be one, and the engine's declaration
contract is what stops that.

A claim has exactly ONE reason, so credited value attributes to a reason exactly: the note a
finalising claim issues carries `payment_reference = claim:<id>`, and that is the join.

### The column that deliberately does not ship

**There is no credited value per PRODUCT, and that absence is the point of the task.**
`effect.issue_credit_note` calls `issueCreditNote` with `selection: { by: "amount" }`, and
`allocateCreditByAmount` spreads that amount pro-rata across every line of the invoice. Those
per-line figures are a correct fiscal allocation and a wrong answer to "what did returns of this
product cost us" — they credit products nobody sent back. The other candidate,
`ClaimItem.lineGrossMinor`, is what the claim ASKED for, which AC2 rules out by name.

So the per-product report carries units and no money, and says why in its `meta` rather than leaving
an absence for a reader to fill in with an assumption. The briefing's rule — an approximated report
is worse than a missing one — applied to a column rather than to a report.

### Two dates, which is what the breakdown asked for a decision on

- **Volume** buckets on `claims.raised_at` — when the customer asked.
- **Credited value** buckets on the credit note's own `effective_at` — when the money went back.

That is the treatment `document-report.service.ts` already applies, and the correct fiscal one: a
note issued in a later period than its invoice belongs to the LATER period. The two column labels
say which, because two columns answering slightly different questions about one window is exactly
the thing a reader assumes away.

It is a **FULL OUTER JOIN** of the two halves rather than a join, because they do not cover the same
rows. Reporting only their intersection would understate both, and a plain join would drop a note
issued this month for a claim raised last month out of the period entirely.

### The rest of the shape

- **Currency is the ORDER's**, on the sales report's precedent: figures per transaction currency,
  never converted, so a reason claimed in two currencies is two rows rather than one number that is
  the sum of two different things.
- **A product with no sales in the window reports NO rate** — `null`, not zero and not a division by
  zero. An empty denominator is not a rate of nothing, and the `meta` says so when it happens.
- **The rate is units CLAIMED over units sold**, not accepted over sold: a customer sending
  something back identifies a listing problem whether or not the claim was upheld. `units_sold`
  counts settled, uncancelled orders exactly as best sellers does, so the numerator there and the
  denominator here are the same population — two definitions of "sold" is how a return rate comes
  out above 100% and nobody can say why.
- **Scoped through `sqlForOrg` against the ORDER**, since `Claim` is `scoped("Order")` and has no
  organisation column of its own.

No migration, no endpoint, no bundle: two registry entries and a repository, which is what T43.1a's
declaration contract was built to cost.

### Tests

`test/integration/returns-reports.test.ts` — 16, one per AC plus the boundaries. Every money
assertion drives a claim through the REAL M40 graph — raise, receive, decide, inspect, finalise — so
the note being joined to is one the effect issued rather than one the fixture wrote to match. The
rejected case goes through the same graph, which is why "a rejected claim credits nothing" is M40's
answer and not this file's assumption.

Two cases are not built that way, for a stated reason: a `legal_documents` row is immutable once
issued (T40.2c, enforced by a trigger) and the effect stamps its note at `now`, so a period BOUNDARY
can only be exercised by issuing through the same single issuing point with a chosen `at`. Nothing
in the file writes a document by hand.

The sabotage pass changed the reconciliation: widening `payment_reference LIKE 'claim:%'` to
`IS NOT NULL` broke nothing, because the join reads the id from character seven and a
`goodwill:late-delivery` reference yields a substring matching no claim — the offset was doing the
filtering by accident. A case now issues a note referencing the same claim id under a different
five-character prefix, `order:<id>`, which is the one shape the offset cannot tell apart. The
credited figure depends on the prefix check rather than on a string length happening not to line up.

---

## One repair to work this branch already landed

`report-engine.test.ts` and `report-period-timezone.test.ts` both assert on a CSV body, and T43.3d's
swap made that body an M42 transfer job — so both needed object storage and the full queue set
rather than one email queue, and both were failing with the 202 the queued branch returns when
`transferRunQueue` is undefined. `reports.test.ts` was updated with the change and these two were
missed. No assertion moved: the columns, their order and the Persian period keys are the figures
those files always checked. Found by running the report suites as a group.
