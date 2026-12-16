# M59 — Reporting Depth

**Branch:** `feat/m59-reporting-depth` · **Base:** `main` · **Worktree:** lane 5 (`qc_wt5`, redis :6395)

M43 built the report engine and eleven reports; it answers _what is the number_. M59 is about
everything a person does after they see it — open the records behind it, write down why a month was
odd, be told before they look — plus the four reports that did not exist yet.

**Issues:** #726 (T59.1) · #399 (T59.2) · #403 (T59.3) · #402 (T59.4) · #401 (T59.5) · #347 (T59.6) ·
#480 (T59.7) · #523 (T59.8).

---

## Running log

### T59.1 — Pin what a report costs to add (#726)

- **Commit:** `dfb727c5 test(reports): pin what a report costs to declare`
- **Files:** `test/unit/report-definition-cost.test.ts` (new), `src/services/reports/types.ts`
  (doc comment on `ReportDefinition` only).
- **Pinned count introduced:** `REGISTERED_REPORTS = 11` — the M43 baseline. Each report M59 adds
  raises it by one in the same commit as the definition. No other lane in round 8 adds a report, so
  this number is M59's alone.
- **Registries touched:** none.
- **Guard verified by breaking it.** Added a required field `sabotageRequiredField: string` to
  `ReportDefinition` and watched both halves fail:
  - `tsc -p tsconfig.test.json` → `report-definition-cost.test.ts(72,7): error TS2322: Type 'true'
is not assignable to type 'never'` (the pinned set) **and** `(89,7): error TS2741: Property
'sabotageRequiredField' is missing … but required in type 'ReportDefinition'` (the minimal
    literal).
  - Then patched the literal to satisfy `tsc` — the shape the change actually arrives in — and the
    TS2322 on the pinned set **survived**, and the suite failed naming the field:
    `expected [ 'cachePolicy', … ] to deeply equal [ … ]  + "sabotageRequiredField"`.
  - Restored with `git checkout -- src/services/reports/types.ts`.
- **ACs:** 1 ✅ (both directions), 2 ✅ (`MINIMAL_REPORT` compiles and `defineReport` accepts it),
  3 ✅ (the failure is a conversation trigger, not a ban — recorded in the doc comment), 4 ✅.

### T59.2 — Drill-through: open the records behind a number (#399)

- **Commit:** `38b0ddb7 feat(reports): open the records behind a number, bound to its moment`
- **Design (D59.1, implemented as a CHECK rather than as care).** The drill-through recomputes; it
  does not store record ids. The caller sends back the `cache.cachedAt` its number came from
  (required, never optional). The engine resolves the **same cache key** through `prepareRun`,
  reads the exact cached answer, takes the cell's figure out of it, recomputes the records now, and
  serves them **only when the two figures are equal**. Unequal, missing or a different `cachedAt`
  → a 200 carrying `reconstructed: false`, a `reason`, and a translated `note` naming the moment.
  That makes exit criterion 4 structural: the engine cannot return records that contradict the
  cell, because it compares them first.
- **New files:** `src/services/reports/drill-through.ts`,
  `test/integration/report-drill-through.test.ts`.
- **Endpoint:** `GET /admin/reports/{key}/drill-through`. **No bundle id from the M59 block was
  used** — it falls under the existing `T30.45`, which already claims `/admin/reports`, the same
  precedent `bundle-map.ts:2328` records for `POST /admin/reports/{key}/export`.
- **Registries touched:** none of the five model registries (no model). `list-filter-contract`'s
  `NO_FILTERS` gained the drill-through route **with its reason** — the record set is fixed by the
  cell and ordered newest-first with an id tiebreaker, and a client-chosen sort would be the first
  way the records stop matching the figure.
- **Pinned counts:** none moved.
- **Guards verified by breaking them — three, each failing by name:**
  1. **Ignored the binding** (dropped `summary.cachedAt !== input.at`, dropped the figure
     comparison, stamped `asAt: now`). Three tests failed: _answers as at the summary's cachedAt_,
     _refuses rather than answering 'as at now' when the data moved since_, _refuses a moment it was
     never asked about_. Restored.
  2. **Dropped the record-level permission check.** ⚠️ **First run of this sabotage PASSED** — the
     actor in the AC 6 test also lacked `users.personal.export`, so the personal check refused the
     same request for a different reason and the assertion could not tell them apart. The record
     check could have been deleted entirely. Fixed the test to give that actor everything **except**
     `orders.view`; the sabotage then failed naming _refuses a caller who may run the report but not
     read the records_. Restored.
  3. **Made the drill-through fan out** (added `ol.id` to the `GROUP BY`, i.e. per-line grain).
     Failed with `expected 3 to be 2` on _a SUM over a joined table: one order, two lines of the
     same product, counted once_. Restored — see the note below.
- ⚠️ **Restore hazard hit and recovered.** `git checkout -- src/repositories/reports/commerce-report.repository.ts`
  on a **tracked** file whose M59 changes were not yet staged discarded them. Rebuilt from the
  design and re-verified. The rule the skill states for `/tmp` copies has a second half worth
  writing down: before sabotaging a tracked file with uncommitted work, `git add` it, so
  `git checkout --` restores from the index rather than from the last commit.
- **ACs:** 1 ✅ · 2 ✅ · 3 ✅ (COUNT on `commerce.returns_by_reason.claimsRaised` over a claim with
  three items; joined SUM on `commerce.best_sellers.netMinor` over an order carrying the same
  product on two lines) · 4 ✅ · 5 ✅ · 6 ✅ · 7 ✅ · 8 ✅ · 9 ✅ · 10 ✅.
- **#691 (exit criterion 5):** asserted that a capability exists which expands to each
  drill-through's `recordPermission` and `personalColumnPermission`, not only that an unauthorised
  actor is refused.
- **i18n:** eight keys added to `src/i18n/messages/{en,fa}/report.ts` — the existing **reports**
  domain file, not a new one. No other round-8 lane touches it, and a second `report.*` catalogue
  would split one namespace across two files.

### T59.3 — Anomaly alerts on the existing scheduler (#403)

- **Commit:** `ad3ae48a feat(reports): alert when a scheduled figure leaves its band`
- **No second scheduler.** The rule is evaluated inside `fireReportSchedule`, on the firing
  `scanDueReportSchedules` already claimed and enqueued. Nothing was added to `queue-names.ts` or
  `worker.ts`; `test/helpers/queue-mocks.ts` is untouched.
  - ⚠️ **Deviation from the sub-task wording, stated plainly.** T59.3's sub-task list says "the
    comparison inside `scanDueReportSchedules`". The sweep only claims and enqueues — it is bounded
    and must stay fast — and running two reports inside it would put the milestone's most expensive
    work in the tightest loop. AC 8 itself asks that the sweep BE `scanDueReportSchedules`, which it
    is; the evaluation rides the firing that sweep produced.
- **Migration:** `20260905210000_m59_report_anomaly_rules` — two nullable columns, no new model:
  `report_schedules.anomaly_rule` (JSONB) and `report_schedule_runs.anomaly_outcome` (TEXT).
  References only tables on `origin/main`; no other round-8 lane touches `ReportSchedule`, and this
  migration references no table another lane creates.
- 🔴 **Pinned count moved: `src/services/notifications/events/registry.test.ts:181`,
  `notificationEvents` 109 → 110.** M60 adds **three** (`ops.upload_sweep.large`,
  `media.scan.infected`, `ops.media_scan.failing`), so **the merged value is 113** — the coordinator's
  corrected figure; 111 was his first registration and is wrong. 110 is what this tree produces, and
  M59 merges last, so this is the tree where the number finally becomes real.
- **Decision recorded (the coordinator asked me to take it): the band is a PERCENTAGE**, and
  `belowAbsolute` is refused **by name** at write time. The metrics a report exposes arrive in one
  `meta` object mixing minor-unit money, plain counts and percentages, so "alert below 100" has no
  unit until you know which metric and which currency — and an ambiguous threshold is the one kind
  that must not exist.
- **New optional field on `ReportDefinition`: `alertMetrics?: string[]`** — D59.4's required
  argument. It is OPTIONAL, so T59.1's cost test is unmoved and the eleven existing reports pay
  nothing. It exists because a rule naming a metric the report does not produce is a band that
  evaluates nothing and fails **silently**; declaring the alertable figures makes that a refusal at
  write time instead. Declared on `commerce.revenue_over_time` (which gains window totals in its
  `meta` — additive) and `commerce.returns_by_reason`.
- **`scheduleSignature` now covers the rule, canonically** (sorted keys, one level into the band),
  or two schedules differing only in their band would hash identically and the second would be
  refused as a duplicate of the first — an operator's alert silently becoming somebody else's.
- **Defect fixed on `main`, not merely an AC met:** `fireReportSchedule` called `requireReport`,
  which throws when a report has left the registry. The firing died, the `ReportScheduleRun` row was
  left `PENDING` for ever, and nothing said why — while the sweep had already advanced `nextRunAt`,
  so nothing retried it. Now a lookup that finishes the run `SKIPPED` with a reason and records
  `REPORT_GONE`. The schedule stays **enabled**: a report absent mid-deployment comes back.
- **Defect FILED, not fixed — [#737](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/737).**
  The other half of the same bug: `requireOwnSchedule` (`schedule.service.ts:316`) also calls
  `requireReport`, so a schedule whose report has left the registry cannot be read, disabled **or
  deleted** by its own owner — the only remedy is a database write. Out of M59's scope: it changes
  what an operator may see on a different surface and needs a product decision about who may clean
  up a dangling schedule.
- **New i18n domain file for the event:** `src/services/notifications/events/report.events.ts`
  (`report_schedule.anomaly`), rather than appending to `ops.events.ts` — M60 is adding an ops event
  and two whole files cannot conflict where two edits to one always can. Eight validation messages
  in `{en,fa}/report.ts`.
- **Guards verified by breaking them — three, each failing by name:**
  1. **Removed the band check** (any move became an anomaly). Failed _sends nothing when the figure
     is INSIDE the band_ and _re-arms once the figure comes back inside_. Restored.
  2. **Removed the no-baseline guard** (divided by an absent baseline). Failed _fires nothing and
     records NO_BASELINE_ with `Expected "NO_BASELINE" / Received "ALERTED"` — literally the
     infinite-rise-on-a-new-shop failure D59.2 names. Restored.
  3. **Made every firing alert** (`wasOutside = false`). Failed _alerts on the first firing outside
     the band and stays quiet for the next four_ and the recovery case. Restored.
- **The quiet cases assert the RECORDED OUTCOME, never the silence.** Three outcomes send nothing
  (`INSIDE_BAND`, `NO_BASELINE`, `STILL_OUTSIDE`); a test asserting only that no notification was
  sent could not tell which guard produced it, so the no-baseline guard could have been deleted with
  the quiet-case test still green. That is why `anomalyOutcome` is a column and not a sentence
  inside `reason`.
- **ACs:** 1 ✅ · 2 ✅ · 3 ✅ · 4 ✅ (five consecutive firings: one `ALERTED`, four `STILL_OUTSIDE`,
  one notification) · 5 ✅ · 6 ✅ · 7 ✅ (the pair, both directions — the creator is told, the
  demoted recipient is not) · 8 ✅.
- **The band's upward edge is capped at 10,000%, found by the gate rather than by design.** The API
  conformance ratchet refused `band.abovePercent` as a new unbounded numeric input on both
  `POST` and `PUT /admin/report-schedules`. `belowPercent` was already bounded at 100 — a figure
  cannot fall more than all the way — and there is no equivalent natural ceiling upward, so the
  number is a judgement. It is there rather than absent for the reason the schema's own description
  already gives about the empty band: a band of a million percent can never fire, which is the same
  silence as no rule and much harder to notice.
  - **Verified by breaking it.** Removed `maximum: 10_000`; _refuses a band so wide nothing reaches
    it_ failed with `expected 201 to be 400`. Restored. The test sends **9,999 first and asserts
    201**, then 10,001 — without that accepted case a refusal would prove only that something in the
    payload was wrong and would have stayed green with the bound gone.
- **20 integration tests** in `test/integration/report-anomaly-alerts.test.ts`.

### T59.4 — Annotations against a report period (#402)

- **Commit:** `961d6726 feat(reports): annotate a report period, not a run`

A `targetType`, not a feature: notes are `Remark` rows with `targetType = "report_period"`, so the
attribution, the pinning and the threading are the ones every other note in the back office uses.
**No new model, no migration.**

- `src/services/reports/annotations.ts` — the period key composed in ONE function, the intersecting
  read, the gate. `POST /admin/reports/:key/annotations`, `PATCH|DELETE /admin/reports/annotations/:id`,
  and the notes attached to the run response **outside** the cache (folded into `meta` they would be
  frozen with the figures).
- 🔴 **The key carries an organisation segment**, which the breakdown did not call for and the
  scoping registry does: `Remark` is `global_()` because "every read reaches it THROUGH the target,
  whose own scoped read decides whether the caller may be there at all". A report period IS that
  target, and a scoped report's figures are per-tenant — so without the segment two organisations
  reading `commerce.best_sellers` for March 2026 compose the SAME key and read each other's notes.
  The value is the distinction `scopeCacheKey` already draws one file over: the acting organisation,
  or `*` for an `all_orgs` reader, or `-` for an `unscoped` report. It stops at the organisation
  deliberately — an `:own` operator's slice is a VIEW of a period, not a different period, and a
  per-actor key would fragment the memory the task exists to build.
- **AC 2 is verified twice**, because a re-run alone cannot show it: once by a hard re-run plus a
  dataset invalidation, and once by REPLACING the definition through the registry seam — new
  columns, fewer granularities, another cache dataset — since a definition is frozen at boot and a
  deploy is the only thing that changes one.
- **AC 3** asserts the query COUNT (`vi.spyOn(prisma.remark, "findMany")` → 1) over a five-period
  window, not just the rows: one round trip per bucket is what a year of days would cost.
- **AC 7** is asserted structurally in `test/unit/report-period-key.test.ts`: the target-type literal
  appears in exactly one source file, so a second composer is caught before the two spellings drift.

**Sabotage (all three restored with `git checkout --` from the INDEX, files staged first):**

1. Deleted the `holdsReportPermission` check in `assertMayAnnotate` → **suite stayed green.** That is
   the finding, not a pass: for a SCOPED report `resolveScope` refuses an ungranted caller on its own
   with the same message, so every case in the file was testing the wrong guard. Added a case on
   `notifications.provider_cost`, which is `unscoped` — `resolveScope` returns null without asking
   anything, so the permission check is the only thing there. The sabotage then fails on exactly that
   case. (The same shape as T59.2's: _a negative authorisation test must use an actor who fails ONLY
   the check under test_ — here the actor was right and the REPORT was wrong.)
2. Made the key's organisation segment a constant → 3 failures (the stored key, the cross-tenant 404,
   the `all_orgs` separation).
3. Dropped the end-side half of the intersection test → the overlapping-periods case fails.

- **ACs:** 1 ✅ · 2 ✅ · 3 ✅ · 4 ✅ · 5 ✅ (sabotage-verified) · 6 ✅ · 7 ✅.
- **21 integration tests** + **6 unit tests**.

**Registries touched (T59.4):**

- `scripts/endpoint-inventory/bundle-map.ts` — **T30.190** appended at the end under a comment naming
  M59 and the coordinator-assigned block. Two deviations from the assignment, both forced by the
  generators and both with precedent in the file:
  - **lane `L6`, not the assigned `L8`** — `reports.routes.ts` is already claimed by T30.45 in L6,
    and `gen:bundles` refuses two lanes sharing a route file. T30.88 and T30.92 made the same move
    ("the bundle follows the file rather than the milestone").
  - **`areas: []`, claiming its four endpoints by `ids`** — an `include` rule would be a second
    RULE claim over `admin-reports` and register as a duplicate; only an explicit `ids` claim
    overrides an area rule. This also puts T30.45 back under the ten-endpoint cap, which the
    drill-through and the three annotation endpoints had pushed it over (12) — **a repair, not a
    side effect**: T30.45 was over the cap in this tree and is under it again.
- `test/unit/endpoint-bundles.test.ts` — **169** added to `SKIPPED_BY_BLOCK_ALLOCATION` (M61's block
  tail; T30.165–T30.168 exist in this branch, so that lane landed and 169 never will), and
  **170–189 reserved** as round 8's other lanes' whole blocks, on the file's own rule that the
  span is reserved rather than the count this lane predicts. **The coordinator prunes both at
  merge** — and should confirm 169, which is M61's to retire.
- `test/endpoint/_meta/bundle-map.test.ts` — T30.190 added to the under-floor allow-list with its
  justification (4 endpoints; T30.45 is at the cap without them).
- `test/endpoint/_meta/list-pagination-contract.test.ts` — `reportAnnotationSchema` exempted: its
  array is `mentionsNotDelivered`, a diagnostic about the note just written. `reportAnnotationsResponseSchema`
  was unused and is deleted rather than exempted.

**Ids used of the assigned block: T30.190 only.** 191–194 are unspent so far; they get their
permanent skip entries at the end of the milestone, once the count is real (the file's explicit
rule — a skip written against a predicted count gives two bundles the same number).

### T59.5 — Cohort retention (#401)

The twelfth report: `people.cohort_retention`, a definition and a query, no new field on
`ReportDefinition` (D59.4 satisfied by having nothing to argue for).

- `src/services/reports/cohort.ts` (new) — the triangle assembly, pure and clock-injected;
  `loadCohortOrders` in `people-report.repository.ts`; the definition in `people.reports.ts`.
- **The assembly is in TypeScript, not in SQL, on purpose.** The reports honour a calendar (T62.2)
  and Farvardin is not `date_trunc('month')` — a SQL-side triangle is right in Gregorian and quietly
  misattributed in Persian, which is the kind of wrong nobody finds by looking. The database does
  what only it can: find every customer whose first order EVER falls in the window, and their orders
  since.
- **A cohort is the period of the first order over all time, not inside the window.** A window-local
  first order invents cohorts — ask for March to June and a customer buying since 2024 becomes a new
  March member and their next purchase becomes retention. Asserted with a 2024 buyer in the fixture.
- 🔴 **AC 2 — the incomplete diagonal.** Every cell carries a `status` in the ROW SHAPE:
  `measured` · `not_yet_measurable` · `no_cohort`. `returned` and `ratePercent` are **null** when not
  measured, and never `0`; the status is what keeps the null from being the blank D59.3 also refuses.
  The **current** period is on the unmeasurable side deliberately — a month three days old is an
  unfinished month, not a low-retention one. Period 0 is the exception and is always measured: the
  cohort defines itself there.
- **AC 3** — a cohort period nobody started in is present with size 0 and status `no_cohort`, which
  is a different statement from `not_yet_measurable`: no amount of waiting produces a rate over an
  empty denominator, so the permanent status wins.
- **AC 4** — `granularities: ["month", "quarter", "year"]`. No `day`: retention by day is not a
  question anybody asks of a shop, and it is the one granularity whose period arithmetic needs civil
  walking in two calendars. `buildCohortTable` throws on it rather than answering it wrongly.
- **AC 5** — no personal columns, so no `personalColumnPermission`, and **no drill-through is
  declared**. The conditional half of the AC ("given a drill-through from it, then
  `personalColumnPermission` is required") is therefore not triggered: the records behind a retention
  cell are a customer list, and `people.customer_value` is the report that serves those, gated behind
  `users.export`. Asserted directly (`drillThrough` undefined, no column `personal`).
- **AC 6** — `heavyAboveDays: 400` on the existing mechanism, no flag of its own. Asserted at the
  threshold (401 queues, 400 does not) **and** through the endpoint: a five-year window is 202 with a
  handle, a four-month window is 200 with rows.

**Sabotage (staged first, restored with `git checkout --`):**

1. Returned `0`/`0%` for every unmeasured cell instead of `null` + status → the AC 2 case and the
   empty-cohort case both fail.
2. Replaced `sqlForOrg` with `TRUE` in `loadCohortOrders` → the cross-organisation case fails. (An
   aggregate hides a scope leak better than a list does: a cohort size of 2 looks exactly as correct
   as one of 1.)

- **ACs:** 1 ✅ · 2 ✅ (own tests, sabotage-verified) · 3 ✅ · 4 ✅ · 5 ✅ (both halves; the second
  vacuously — no drill-through) · 6 ✅.
- **11 unit tests** (fixed clock, no database) + **10 integration tests**.

**Pinned count moved:** `REGISTERED_REPORTS` in `test/unit/report-definition-cost.test.ts`
**11 → 12**. It rises once per report M59 adds, in the same commit as the definition; no other lane
in round 8 adds a report.

### T59.6 — Notification analytics (#347)

The thirteenth report: `notifications.delivery_analytics`, per `eventKey` × `channelKind`.

- `src/repositories/reports/notification-report.repository.ts` (new), the definition appended to
  `notification.reports.ts`, and one declaration appended to
  `src/services/notifications/channels/kinds.ts`.
- 🔴 **AC 2 is a QUERY SHAPE, not a care.** Deliveries and tracking events are counted in **two
  separate aggregates** joined on `(event_key, channel_kind)`. One query with a `LEFT JOIN` onto
  `notification_tracking_events` fans out — a delivery with three tracked links clicked becomes three
  rows, so `COUNT(*)` reports three sends — and it inflates in the flattering direction, which is why
  nobody reports it. Engagement is `COUNT(DISTINCT delivery_id)`. The model's own
  `@@unique([deliveryId, kind, linkRef])` stops the pixel-proxy repeats; it does **not** stop the
  fan-out, because three different links are three legitimate rows.
- **AC 4 is DECLARED, never inferred.** New:
  `CHANNEL_REPORTS_ENGAGEMENT: Record<ChannelKind, boolean>` in `kinds.ts`, on `CHANNEL_ADDRESSING`'s
  precedent directly above it — a record, so a new kind is a compile error rather than a silent
  "cannot report opens". Only `email` is true, for a mechanical reason: the open pixel and the link
  rewriting apply to an HTML body and to nothing else. An untracked channel reads `not_supported`
  (M51's own word for the same distinction) with `opened`/`clicked`/`openRatePercent` **null**; a
  tracked channel nobody opened reads `tracked` with **zero**. Both halves are asserted.
- **AC 3** — one column per failure class plus `failedUnclassified`, and the four are asserted to sum
  to `failed`, so a class nobody thought of cannot vanish between them.
- **AC 5** — `is_test = false` is in the filter used by **both** aggregates. A test send excluded from
  the deliveries but not from the engagement would make opens exceed deliveries; there is a case for
  exactly that.
- **AC 6** — asserted structurally: `recipient` is not a column, nor is anything from which one could
  be rebuilt, and the report declares no `personal` column and no `personalColumnPermission`.
- The open rate is over what the provider **accepted**, not over what was attempted: putting the
  failures in the denominator turns a provider outage into a template problem.

**Sabotage (staged first, restored with `git checkout --`):**

1. `COUNT(*)` instead of `COUNT(DISTINCT delivery_id)` → the two AC 2 cases fail.
2. `is_test = false` → `TRUE` → four cases fail across AC 1, 2, 3.
3. `tracked = true` unconditionally → the AC 4 case fails.

- **ACs:** 1 ✅ · 2 ✅ (sabotage-verified, with the repeat-tracking fixture) · 3 ✅ · 4 ✅ · 5 ✅ ·
  6 ✅.
- **15 integration tests**, all off one deliberately awkward fixture.

**Pinned count moved:** `REGISTERED_REPORTS` **12 → 13**.

**Shared file touched:** `src/services/notifications/channels/kinds.ts` — one appended `const`, no
existing line changed. Nothing else in round 8 is known to touch it; flagged for the coordinator.

### T59.7 — Block usage (#480)

The fourteenth report: `catalog.block_usage`, with a drill-through onto the pages a type appears on.

- `src/repositories/reports/content-report.repository.ts` (new), the definition appended to
  `catalog.reports.ts`, and **one action added to `content_types` in `catalog.ts`** (`report`).
- 🔴 **AC 1 is a JOIN DIRECTION, and it is the first test.** The scan is a LEFT JOIN _from_
  `content_types`. A `GROUP BY` over `entry_blocks` — the obvious way to count usage — cannot produce
  the zero row at all, and the zero row is the only one that answers "which types can we retire".
- **A second route to the same failure, found by the cross-organisation test rather than by
  thinking.** The org narrowing was first written as a second `LEFT JOIN` onto `entries`; a type used
  only by _another_ organisation then has a block row and no entry row, and every way of writing that
  predicate drops the type from this tenant's report entirely. The placements are now narrowed inside
  a **derived table**, so the type survives the filter. The comment in the repository says so.
- **AC 4** — `uses` (placement rows) and `entries` (distinct pages) are separate columns, asserted
  with a fixture where one type is placed once on five pages and another five times on one: same
  five placements, completely different retirement conversation.
- **AC 3** — `Restrict` is named in the report's own description, there is a `deletable` column, and
  the test **checks the claim against the database**: the delete the report predicts will fail, fails.
- **AC 2** — the "where is it used" list is a T59.2 **drill-through**, so it is bounded, paginated,
  counted in SQL, and gated on `content_types.view` — a right distinct from the report's own, which
  the boot guard requires. Both measures drill: `uses` recomputes at placement grain and `entries` at
  entry grain, and the engine's equality check is what stops an entry-grain page being served under a
  placement-grain number.
- **Scoped, not unscoped**, and the reason is in the `ownerNote`: block types are instance-wide but
  placements are entries, which carry an organisation. A tenant sees where _they_ used a type; only a
  caller holding `:all_orgs` sees the instance — and only they can decide a retirement, because
  `Restrict` is refused by **any** organisation's placement.
- **The window is ignored, deliberately and in writing** (`meta.window`): a block placed two years ago
  and still on the page still blocks the deletion, so a windowed count would answer a question nobody
  asked with a number somebody would act on.
- **#691 reachability asserted**: `content_types.report` is reachable — some capability's expansion
  contains it — because a gate nobody can pass is indistinguishable from one that works.

**Sabotage (staged first, restored with `git checkout --`):**

1. `LEFT JOIN` → `JOIN` → **five** cases fail, the AC 1 case first.
2. The org predicate → `TRUE` → the cross-organisation case fails.

- **ACs:** 1 ✅ · 2 ✅ · 3 ✅ · 4 ✅.
- **12 integration tests.**

**Registry touched:** `src/services/authz/catalog.ts` — `report` added to `content_types`'s actions,
with the comment saying why it sits there rather than on a resource of its own. No other line changed.

**Pinned count moved:** `REGISTERED_REPORTS` **13 → 14**.

### T59.8 — Membership reporting (#523)

The fifteenth report: `people.membership`, per plan and per currency, with a drill-through onto the
members.

- `src/repositories/reports/membership-report.repository.ts` and
  `src/services/reports/definitions/membership.reports.ts` (both new, one line in `registry.ts`), and
  **one action added to `subscriptions` in `catalog.ts`** (`report`).
- 🔴 **A stale premise in the breakdown, found by reading the code.** AC 2 says grace conversion is
  computed "from `Subscription.graceEndsAt` and the subsequent status". It cannot be:
  - `renewal.service.ts:350` sets **`graceEndsAt: null`** when a renewal lands, and captures **no
    change record** — so a membership that came back is indistinguishable from one that never
    entered grace.
  - `expireSubscription` does **not** clear it, so the LOST half is still readable.
  - A row-only rate therefore reports **every recovery as a loss — 0%, confidently, about the
    feature the metric exists to judge.**

  The numerator is read instead from `SubscriptionChargeAttempt`, which survives the renewal: a
  `SUCCEEDED` charge whose `attemptedAt` is later than its own `periodKey` is a payment that landed
  after the term had run out, which is what being in grace means. The denominator is that plus the
  memberships whose `graceEndsAt` fell in the window and are now `EXPIRED`.

  **The limit is stated in the code and in the report's own description**: a member who renews BY
  HAND writes no charge attempt, so a manual recovery is invisible and the rate is a **floor**. That
  is the honest direction of error — an unrecorded recovery shows up as a lapse, where the row-only
  version shows up as a confident zero. _Flagged for the coordinator: the AC's stated mechanism does
  not exist, and the substitute is a floor rather than an exact figure._

- 🔴 **Every count is derived from DATES, not from `status`.** `Subscription.status` is the state a
  row is in _now_: a membership that ran all through March and expired in April is `EXPIRED` today,
  so `WHERE status = 'ACTIVE'` would say March had fewer members than it did — and would say
  something different again next month, which a closed period must not do. The cost is stated in
  `meta`: a `SUSPENDED` membership counts as entitling for the part of the window before it was
  suspended, because nothing records when the suspension began.
- **AC 5** — churn is `ended / activeAtStart`, declared. A term that ends inside the window on a
  membership that is still `ACTIVE` was **renewed** and is not a loss; that is the case a naive
  `ends_at BETWEEN` counts as churn, and it has its own test. With nobody at the start the rate is
  `null`, never `0%`.
- **AC 3** — `autoRenew`, `withMandate` and the status counts are three separate columns and none is
  derived from another.
- **AC 4** — a granted membership has no order, lands in the `-` currency group, counts as an active
  member, and is excluded from the money and renewal metrics with `granted` as its own column.
- **AC 6** — no summary column names anybody; the members are a drill-through declaring **both**
  `recordPermission: "subscriptions.view"` and `personalColumnPermission: "users.personal.export"`,
  and each is asserted with an actor who fails **only** that check.
- `activeMembers` is deliberately **not** a drillable measure: it is a point-in-time count and the
  record page is every member of the cell, so the engine would refuse every time it was opened. The
  two that are drillable (`members`, `payingMembers`) are both counted in SQL over the whole set.
- Lifetime value comes from the **orders'** own snapshots, per currency, never from the plan's
  current price (M50's rule) — the plan's price lives on a catalogue entry that can be repriced.
- **#691 reachability asserted** for `subscriptions.report`.

**Sabotage (staged first, restored with `git checkout --`):**

1. Dates → `status = 'ACTIVE'` → 2 cases fail.
2. Dropped `attempted_at > period_key` → the on-time-renewal case fails (every renewal becomes a
   recovery).
3. Dropped the `GROUP BY` in the recovery CTE → **first attempt PASSED.** The fixture had one
   `SUCCEEDED` attempt per subscription, so there was nothing to fan out. Added a **second** late
   recovery on the same subscription (a member who lapsed twice in one window), which is what makes
   the aggregate load-bearing — without it that member is counted twice and every other figure on
   the row doubles with them. The sabotage then fails.
4. Dropped `graceUnresolved` → 2 cases fail.

- **ACs:** 1 ✅ · 2 ✅ (with the mechanism substituted and the reason recorded) · 3 ✅ · 4 ✅ ·
  5 ✅ · 6 ✅.
- **21 integration tests.**

**Registry touched:** `src/services/authz/catalog.ts` — `report` added to `subscriptions`'s actions.

**Pinned count moved:** `REGISTERED_REPORTS` **14 → 15**.

---

## Decisions from the coordinator

- **T59.3 may add one nullable `Json` column to `ReportSchedule`** (option (a)), no new model. The
  round-8 lane brief's "if you find yourself editing schema.prisma, stop and ask" was written by
  generalising T59.4's "no new model" over T59.3, which the breakdown had already scoped as a
  schema change; the coordinator is correcting the brief on `main`. Three conditions:
  1. `scheduleSignature` must cover the rule, canonically (sorted key, the way `canonicalFilters`
     does) — two schedules differing only in their band hash identically otherwise, and
     `findScheduleBySignature` refuses the second as a duplicate.
  2. Validate at write time **and** again at every run, the discipline `filters` already carries.
  3. `null` = no rule, skipped by the sweep **without** recording a reason — distinct from AC 5's
     "the comparison window has no data", which is a rule that exists and could not be evaluated
     and which does record why.
     Plus: absolute vs percentage band is a decision to take and record, refusing the other shape in
     `validate` rather than accepting both.
- 🔴 **Pinned count shared with lane 2 (M60).** `src/services/notifications/events/registry.test.ts:181`
  asserts `notificationEvents` has length **109**. T59.3 adds the anomaly-alert event (+1) and
  M60's T60.6 adds `INFECTED` (+1). **Write the number this tree produces (110) and report the
  move**; the coordinator re-runs the count on the merged tree. A guessed number is wrong in
  whichever merge order happens and looks reconciled, which is worse. **The merged figure is 113**,
  corrected from his first registration of 111: M60 adds three events, not one.
  Register: `docs/milestones/round-8-pinned-counts.md` on `main` (arrives on rebase).
- T59.3's notification event gets **its own i18n domain file**, not a shared one — M60 adds an
  event too.
- Migration order confirmed clear: `report_schedules` is on `origin/main`, no other round-8 lane
  touches `ReportSchedule`, and this migration references no table another lane creates.

## Pinned counts moved — reported, NOT reconciled

Each number below is **what this tree produces**. Per `docs/milestones/round-8-pinned-counts.md`,
this lane does not reconcile against another lane's tree; the coordinator re-runs the count on the
merged tree, which is the only tree where the answer is real.

| count                                                             | on `main` | here    | why                                                                                                                                       |
| ----------------------------------------------------------------- | --------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `notificationEvents` — `events/registry.test.ts:181`              | 109       | **110** | T59.3's anomaly-alert event. **M60 adds three — merged is 113.**                                                                          |
| `REGISTERED_REPORTS` — `test/unit/report-definition-cost.test.ts` | 11        | **15**  | T59.5, T59.6, T59.7, T59.8, one per commit. No other round-8 lane adds a report.                                                          |
| the under-floor bundle list — `_meta/bundle-map.test.ts`          | 24        | **25**  | `T30.190`. Counted with the register's own parser snippet on the merge base (24), `origin/main` (24) and this branch (25) — never by eye. |

**Bundle ids spent of T30.190–T30.194: `T30.190` only. 191–194 are now written into
`SKIPPED_BY_BLOCK_ALLOCATION`** — the permanent map — on the coordinator's correction, and the count
is real rather than predicted: the milestone is code-complete and the four new report endpoints went
into T30.190 together.

The earlier reasoning here ("a skip entry belongs there once the milestone has merged") was wrong for
**this** lane specifically. M59 merges LAST of round 8. Every lane beneath it leaves its own permanent
tail as it lands and has its reservation above pruned — so at the final merge M59's tail would be the
only unexplained gap left in the file, with no lane behind it to catch it. **Probed both ways rather
than assumed**: deleting `192` fails the contiguity assertion by name; deleting `194` — the top of the
run — fails **nothing**, which is exactly why a tail above the highest claimed id has to be written by
hand instead of trusted to a guard.

🔴 **And a defect of my own, found by the same audit: `170`–`189` were in the WRONG MAP.** They were
written into `SKIPPED_BY_BLOCK_ALLOCATION` — "permanently unused" — when their meaning is "another
lane holds this and will land it", which is `RESERVED_BY_ANOTHER_LANE`. Left there, the first of those
ids to land (M60's `T30.170`) would have hit _a skipped id must NEVER exist_. Moved, with the reason
in the comment.

`test/unit/endpoint-bundles.test.ts` also carries, per the brief's reservation protocol:

- **`169` → `SKIPPED_BY_BLOCK_ALLOCATION`** — M61's unused block tail. T30.165–T30.168 exist in this
  tree, so that lane landed and 169 never will. **Settled by the coordinator**: the entry is correct
  and is not M61's to retire. M52 and M62b wrote the identical entry, so this one is **pruned rather
  than appended** on the rebase — whichever of the three lands first carries it.
- **`170`–`189` → `RESERVED_BY_ANOTHER_LANE`** — M62b, M60, M52 and M54's whole blocks, reserved
  rather than the counts this lane would guess. They are deleted as each lane merges. (They were
  first written into the **permanent** map by mistake; see above.)
- **`191`–`194` → `SKIPPED_BY_BLOCK_ALLOCATION`** — M59's own tail, permanent, written once the
  count was real. The coordinator asked for these because this lane merges last and nothing behind
  it would notice the gap.

## 🏷️ This merge request needs the `breaking-change` label — and it is NOT a break

`spec:diff` reports 8 breaking changes, all of them the four required properties **inside** the new
**optional** `anomalyRule` object, on `POST` and `PUT /admin/report-schedules`. They are a **false
positive in the rule**, filed as **#744**:

- `anomalyRule` is absent from the body's top-level `required` — a caller that omits it is
  unaffected, and a caller that sends it could not have done so before, because the object did not
  exist. **No request that was valid before is invalid now**, which is the whole definition of the
  rule being applied.
- `spec-diff/lib.ts:309` flattens the body to dotted paths and builds `required` per object, so
  `anomalyRule.band` is "required" — and nothing asks whether an **ancestor** on that path is
  optional.

The label is needed because CI reads it to pass the gate. The reasoning is written into
**`docs/api-versioning.md`** under a heading that says plainly it is not a break, because that file
is the durable record and a bare label six months later is a boolean with the reasoning gone.

**Not fixed here on purpose**: `spec-diff/lib.ts` classifies every lane's API surface, and a feature
lane changing what "breaking" means for four other lanes mid-round should be one commit by the
coordinator, not five. Weakening `anomalyRule`'s own `required` to silence it was rejected — it would
let `{"anomalyRule": {}}` past the schema to be caught only at runtime, and moving a contract out of
the contract to satisfy a linter is what #530 exists to prevent.

The other 12 findings are additive: three new paths and nine new response properties.

## Findings raised, not fixed here

- 🔴 **#743 — `typecheck` is red on `origin/main` (`5fbecfba`), and it is not this branch's.** Every
  error is in `test/unit/issue-status-milestone.test.ts`, which arrived in `e90efe4b`:
  `@ts-expect-error` sits above a MULTI-LINE import while TS7016 is reported at the module specifier
  five lines down, so the directive suppresses nothing, is then itself TS2578 for suppressing
  nothing, and the untyped import makes nine more parameters implicitly `any`. This branch's
  pre-rebase gate was green through `typecheck`; the file is byte-identical to `origin/main`; this
  branch touches neither it nor `scripts/gitlab/issue-status.mjs`. **Not fixed here**: the fix is one
  line, which is exactly why five lanes repairing it independently is worse than one commit on
  `main`. Every round-8 lane inherits it on rebase.
- 🔴 **#744 — `spec:diff` calls a required property of a new OPTIONAL object breaking.** See the
  label section above.
- 🔴 **T59.8 AC 2's stated mechanism does not exist.** The AC says grace conversion is computed
  "from `Subscription.graceEndsAt` and the subsequent status". `renewal.service.ts:350` sets
  `graceEndsAt` back to **null** on renewal and captures no change record, so a recovery leaves no
  trace on the row and a row-only rate reports **0%** about the feature the metric exists to judge.
  Implemented from `SubscriptionChargeAttempt` instead, which makes the rate a **floor** — a member
  who renews by hand writes no attempt. Recorded in the code, in the report's description and here;
  **no issue filed, because it is this milestone's own AC rather than a defect in shipped code.**
  The coordinator may want it recorded against M48.
- **#737** — `requireOwnSchedule` throws for an UNREGISTERED report, so a schedule whose report has
  been removed from the registry cannot be read, disabled or deleted by its owner. Filed rather than
  fixed on the coordinator's instruction: it is M43 behaviour, not M59's.

## The gate

Rebased onto `main` at `c88f376b` (which carries `e2b5bea2`, the typecheck repair — see #743 below),
then run in full:

```
TEST_WORKERS=3 npm run gate    # EXIT=1
```

| step                   | exit                                         |
| ---------------------- | -------------------------------------------- |
| `typecheck`            | 0                                            |
| `lint`                 | 0                                            |
| `build`                | 0                                            |
| `format:check`         | 0                                            |
| `gen:inventory:check`  | 0                                            |
| `gen:bundles:check`    | 0                                            |
| `gen:collection:check` | 0                                            |
| `gen:index:check`      | 0                                            |
| `spec:diff`            | **1**                                        |
| `test`                 | 0 — **749 files, 7,642 tests, 7,642 passed** |

**`The gate failed at: spec:diff`, and only there.** All eight of its findings are the four required
properties inside the new **optional** `anomalyRule` object, on `POST` and `PUT
/admin/report-schedules` — the false positive filed as **#744** and reasoned out in
`docs/api-versioning.md`. **This merge request needs the `breaking-change` label**; see the section
above for why that label is not an admission of one.

`test/unit/endpoint-bundles.test.ts` was corrected after this run (the two map changes above) and
re-run on its own: 19 passed, `prettier --check` clean.

## What is left

Nothing to build. All eight tasks are committed. The merge request, its label, and the coordinator's
merge remain.
