# Milestone M59 — Reporting Depth (task breakdown)

**Status:** ✅ **Approved by the owner, 2026-09-05.** Every decision in this document is answered; the breakdown itself was approved with the other seven of its round.
**Milestone:** `M59 — Reporting Depth` (GitLab milestone id 460)
**Issues:** #399, #403, #402, #401, #347, #480, #523 — **seven, all backend.**
**Moved out during breakdown:** #406 and #407 → **M32**, approved by the owner 2026-09-05 (D59.0).

---

## Recap — the goal, from → to

**The thesis.** M43 built the engine and eleven reports. It answers _what is the number._ **M59 is
about everything a person does after they see it.**

|                         | the question it answers                                 |
| ----------------------- | ------------------------------------------------------- |
| **#399** drill-through  | _which records is that?_                                |
| **#402** annotations    | _why was that month odd?_                               |
| **#403** anomaly alerts | _tell me before I look_                                 |
| #407 freshness          | _is it current?_ — **already answered by the API** (F2) |
| #406 favourites         | _these three are the ones I open_                       |

The other four are simply **"there is no report for that yet"**: #401 cohort retention, #347
notification analytics, #480 block usage, #523 membership.

**From.** A report returns rows and a number, and the number is a dead end. Nothing links it to the
records behind it, nothing records why a period looked strange, and nobody hears about a figure
until they go and open it.

**To.** A number you can open, annotate, and be told about.

**Effort:** L. **Dependencies:** none blocking. Every mechanism M59 needs already exists — the
scheduler, remarks, tracking events, the membership grace column. What does not exist is the one
thing #399 asks for.

---

## 🔴 The design constraint, written by the code itself

`defineReport`'s own doc comment states the milestone's risk before this breakdown got to it:

> _"The precedent this milestone is written against built the framework and shipped two reports in
> six years. So the factory is deliberately small: what it costs to add a report is the thing under
> design here."_

**M59 adds five capabilities that each want a slot on every definition** — drill-through, anomaly
thresholds, annotations, favourites, freshness. The obvious implementation gives each one an optional
field on `ReportDefinition`, and the factory that was deliberately small becomes the factory the
precedent had. **Then reports stop being added, which is the failure M43 was written against.**

So this milestone has an unusual exit criterion: **adding a twelfth report must not cost more after
M59 than it did before.** T59.1 makes that measurable instead of aspirational, and it is deliberately
the first task rather than the last — the four new reports are then built under the guard rather than
audited against it afterwards.

---

## What the code says — read before planning

### F1 — Eleven reports, one factory, guards that throw at module load

`defineReport` validates the key shape, the label, the category, **the permission against M33's
catalog** (not the coarse capability enum — a permission the catalog lacks is a report nobody can ever
run), the filter schema, and the cache policy. Everything throws at **module load**, so a malformed
report stops the process starting rather than reaching an operator as a 500, an unexplainable 403,
or — the comment's own worst case — **a number**.

Registered today, across six files: `commerce.best_sellers`, `commerce.revenue_over_time`,
`catalog.unsold_stock`, `catalog.unmet_demand`, `catalog.price_history`, `returns.by_reason`,
`returns.by_product`, `people.customer_value`, `notification.provider_cost`, and the tax and sales
reports.

### F2 — 🔴 #407 needs **no backend work at all**

#407 says _"T43.1c already returns the metadata; this is a panel contract making sure it is shown."_
**It is right**, and more completely right than it claims. `runReportResponseSchema` carries:

```
cache: { cached, cachedAt, ageSeconds, periodClosed, ttlSeconds }
```

and `report.service.ts:413` populates `cachedAt` on an **uncached** run too
(`{ cached: false, cachedAt: now, ageSeconds: 0 }`), so "as at 09:14" is available for every
response, cached or fresh. There is nothing to build here on this side of the wire.

### F3 — 🔴 #406 and #407 both say **`target M32`** in their own text

Not M43, not "M43 follow-up" — **M32, the admin-panel milestone**. Two of the nine issues in this
milestone are panel work, and one of those two (F2) has no backend half at all. See D59.0.

### F4 — #399 is the only issue that changes what a report **is**

```ts
export interface ReportResult {
  rows: ReportRow[];
  series?: ReportSeries[];
  meta?: Record<string, ReportCell>; // "part of the cached value"
}
```

**Nothing anywhere links a cell to the records behind it.** And the hard half is not the link, it is
the cache: `meta` is cached _with_ the result, so either the record ids are cached alongside every
number — which multiplies the cache by the size of the underlying sets — or the drill-through
recomputes, and then it can **disagree with the number on the screen**. A drill-through that shows
41 orders under a cell reading 43 is worse than no drill-through, because it destroys trust in both.
D59.1 answers this.

### F5 — Everything the other six need already exists

| issue                       | the mechanism, already in `main`                                                                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #403 anomaly alerts         | `ReportSchedule`, `ReportScheduleRun`, `scanDueReportSchedules`, `schedule-cadence.ts` with its cadence CHECK constraint                                        |
| #402 annotations            | `Remark` — `targetType`/`targetId`, a required `authorId` ("an unattributed internal note is gossip"), pinning, threading                                       |
| #347 notification analytics | `NotificationDelivery` (`status`, `attempts`, `failureClass`, `sentAt`, `channelKind`, `eventKey`) **and** `NotificationTrackingEvent` with `kind` = open/click |
| #401 cohort retention       | `people.customer_value` already computes the underlying figures                                                                                                 |
| #480 block usage            | `EntryBlock.blockTypeId → ContentType`, `onDelete: Restrict`                                                                                                    |
| #523 membership             | `Subscription` with `status`, `graceEndsAt`, `autoRenew`; `MembershipPlan`, `MembershipUsage`, `SubscriptionChargeAttempt`                                      |

### F6 — 🔴 #480's whole purpose is the rows that have no data

The block-usage report exists to decide **which block types to retire**. The interesting row is
therefore a block type used **zero** times — and a `GROUP BY` over `entry_blocks` **cannot produce
it**, because a type with no rows contributes no group.

The report must be a left join **from** `ContentType`, and the obvious implementation is the one that
silently omits exactly the answer the report was built for. It is a small task with one way to get it
completely wrong.

### F7 — `NotificationTrackingEvent` already solved the counting trap, and #347 must not undo it

```prisma
/// Recorded ONCE per (delivery, kind, link). A tracking pixel is fetched by
/// every proxy and preview pane in the chain, and counting each of those
/// would turn "somebody read this" into "somebody's mail server exists".
@@unique([deliveryId, kind, linkRef])
```

The de-duplication is in the **write** path. A report that counts rows inherits it; a report that
counts anything else — attempts, raw pixel hits, a join that fans out — reintroduces the defect the
comment describes. #347's open rate is a count of distinct deliveries, and its AC says so.

---

## Technical research

| Finding                                                                                                                                                                                                                                                                                                       | What it decides                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Drill-through in analytics tools is conventionally implemented by **re-running the metric's own query with the cell's grouping keys applied as filters**, rather than by storing the row set — storage grows with the data and the stored set goes stale the moment anything is written.                      | D59.1's first half: recompute, do not store.                                                                |
| The failure that makes drill-through untrustworthy is the **detail disagreeing with the summary**, and the standard mitigation is to bind both to the same point in time rather than to the same query.                                                                                                       | D59.1's second half: the drill-through is bound to the summary's `cachedAt`, and says so when it cannot be. |
| Anomaly detection on business series conventionally starts with **comparison against the same period last cycle** plus a fixed band, not with a statistical model. Seasonal business data breaks naive standard-deviation bands, which fire every December.                                                   | D59.2 — a declared comparison and a declared band, no model. The engine already computes `comparison`.      |
| Cohort retention is conventionally a **triangle**: cohorts down, periods-since-first-event across, each cell a rate over the cohort's own size. Its defect is the incomplete final diagonal — the newest cohort has not lived long enough — which reads as a collapse in retention if rendered like the rest. | D59.3 — the incomplete cells are marked, not blanked and not rendered as zero.                              |

---

## Decisions

### D59.0 — ✅ #406 and #407 moved to **M32**. M59 is seven backend issues.

**Approved by the owner, 2026-09-05, and applied** — both issues now carry the M32 milestone, each
with a note recording why.

Both name `target M32` in their own text (F3), and #407 has **no backend half at all** (F2). A
backend milestone carrying two panel items cannot answer "is M59 done" without a footnote.

What M32 inherits, so it is not rediscovered there: #407 is _display what the API already returns_
(`cache.cachedAt`, populated on cached and uncached runs alike); #406's filter half is `SavedView`
(M42 T42.1h) and what remains is a per-operator pin, which is panel state.

### D59.1 — Drill-through **recomputes**, and is **bound to the summary's timestamp**

A cell carries the grouping keys that produced it. The drill-through endpoint re-runs the report's
own underlying query with those keys as filters, and returns records — not a stored set (F4).

**And it carries the summary's `cachedAt`.** If the caller's number came from a cache written at
09:14, the drill-through answers _as at 09:14_ or **says it could not**. It never silently answers
"as at now" under a number from twenty minutes ago: a detail that disagrees with its summary is worse
than no detail, because it destroys confidence in both.

The honest failure — _"this figure is from 09:14 and the records behind it can no longer be
reconstructed for that moment"_ — is a supported outcome, not an error. **A report that admits a
limit keeps the trust that a report which guesses loses.**

### D59.2 — An anomaly is a **declared comparison against a declared band**. No model.

`comparison` already exists in the run response. An anomaly alert is a scheduled run, a comparison to
the same window one cycle back, and a band the operator sets. No standard deviations, no seasonality
model, no learned baseline — those fire every December on any real shop's data, and an alert that
cries wolf is turned off, after which it is worse than not existing.

It rides `ReportSchedule` and notifies through the existing engine. **No second scheduler.**

### D59.3 — The incomplete diagonal of a cohort table is **marked**, never blanked or zeroed

The newest cohorts have not lived long enough to have a month-6 figure. Rendering that as `0` shows a
retention collapse that did not happen; rendering it as empty is indistinguishable from "nobody
returned". Both are wrong answers with confident shapes. The cell says _not yet measurable_.

### D59.4 — New reports add **no new fields to `ReportDefinition`** unless the milestone argues for it

Each of the four new reports is a definition file and a query. If one needs a new field on the
factory's interface, the merge request states which and why — because that is the sentence that turns
into the precedent's six-years-two-reports outcome if it is written five times without comment.

### D59.5 — Annotations reuse `Remark`, keyed by report **and period**

`targetType = "report_period"`, `targetId` composed from the report key and the period bounds. No new
model, and the required `authorId`, the pinning and the threading all arrive free.

The one thing to decide deliberately: an annotation is against a **period**, not a run — so it
survives a re-run, a cache flush and a definition change. That is what makes next year's reader find
it.

---

## Entry criteria

- [ ] Worktree provisioned; databases and Redis allocated; harness green and naming this lane's database.
- [ ] Rebased onto `origin/main`; **`npm ci`, `prisma generate` and `node scripts/vendor/renderer.mjs`
      all re-run** — three artefacts live outside the tree and each, when stale, presents as somebody
      else's feature being broken.
- [x] **D59.0 answered and applied** — #406 and #407 are M32's; M59 is seven backend issues.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against deliberately broken code, the
   break recorded in `docs/mr/<branch>.md`.
2. The ten-command gate green locally — each command unpiped, its own exit code read, and **nothing
   else running on the box**. Two suites on one database is not a flake; it is two processes seeding
   each other's tables, and it presents as hundreds of unrelated failures.
3. 🔴 **Adding a twelfth report costs no more than adding the eleventh did.** T59.1 pins it.
4. 🔴 **No drill-through ever contradicts the number it was opened from.** Where it cannot answer, it
   says so.
5. Every new report declares its permission against the **catalog**, and a super-admin is asserted to
   reach it — not only that an unauthorised actor is refused (#691).
6. 🔒 Reports that touch people (#401, #347, #523) declare their `personal` columns and the
   `personalColumnPermission` that unlocks them. A cohort table is aggregate; the drill-through out
   of one is not.
7. No new scheduler, no second remarks mechanism, no second tracking-event counter.
8. No AI trace.

---

## Task dependency order

```
T59.1  Pin the cost of adding a report   ── FIRST. The four new reports are then built under it.
T59.2  Drill-through (#399)              ── the structural task; independent of the rest
T59.3  Anomaly alerts (#403)             ── independent
T59.4  Annotations (#402)                ── independent
   the four new reports, all independent of each other and of the above:
T59.5  Cohort retention (#401)
T59.6  Notification analytics (#347)
T59.7  Block usage (#480)
T59.8  Membership reporting (#523)
```

Only T59.1 is ordered. Everything else can run in any order — which is the point of a registry whose
definitions do not know about each other.

**Effort roll-up:** S×2 · M×4 · L×2 → **L**.

---

### T59.1 — Pin what a report costs to add `effort:S` · deps: none

**Goal / why:** M43's factory was kept small on purpose, against a precedent that shipped two reports
in six years. M59 adds five capabilities that each want a slot on every definition. Without a
measurement, "we kept it small" is a claim nobody can check, and the four reports this milestone adds
are exactly the moment the claim stops being true.

**Personas:** 🏗️ architect · 🧪 test

**Current state:** `defineReport` validates key, label, category, permission-against-catalog, filter
schema and cache policy, all at module load. `ReportDefinition` has 15-odd fields, most optional.

**Target state:** a test that fails when a **required** field is added to `ReportDefinition`, and a
recorded baseline of what a minimal report declaration looks like.

**Affected files (likely):** `test/unit/report-definition-cost.test.ts`,
`src/services/reports/types.ts` (comment only)

**Sub-tasks:**

- [ ] `test/unit/report-definition-cost.test.ts` — the required-field set, asserted exactly.
- [ ] The minimal legal declaration, written out as a literal in the same test.
- [ ] The count of registered definitions, so a deletion is visible.
- [ ] The doc comment on `ReportDefinition` pointing at the test and saying what it is for.

**Acceptance Criteria:**

1. **Given** `ReportDefinition`, **then** a test asserts the exact set of **required** fields, and
   fails naming any addition. Optional fields are free; a required one is a tax on all eleven
   existing reports and every future one.
2. **Given** the smallest legal report declaration, **then** it is written out in the test as a
   literal and compiles. That literal **is** the cost, expressed as something a reader can see.
3. **Given** a new required field added during this milestone, **then** the test fails and the merge
   request must argue for it. The test is not a prohibition — it is a **conversation trigger**.
4. **Given** the eleven existing definitions, **then** a test asserts the count, so a report deleted
   to make a number look better is visible.

**Definition of Done:**

- [ ] All ACs verified; AC 1 sabotage-verified by adding a required field and watching it fail.
- [ ] The doc comment on `ReportDefinition` points at the test and says what it is for.
- [ ] No AI trace.

**Test notes:** Unit only, and it is a type-level test as much as a runtime one: the literal in AC 2 must
**compile**, which is what makes it a measurement of the declaration cost rather than a comment about
it. Run it first against today's `ReportDefinition` so the baseline is recorded before the milestone's
four new reports touch it.

**Risks / edge cases:** the plausible objection is that this test is bureaucracy. It costs one file and it is the
only thing standing between this milestone and the outcome M43's own comment names.

---

### T59.2 — 🔴 Drill-through: open the records behind a number `effort:L` · deps: none

**Goal / why:** the only issue in M59 that changes what a report is, and the one with a failure mode
worse than not shipping: a detail view that disagrees with its summary destroys trust in both.

**Personas:** 🏗️ architect · 🔒 security · ⚡ performance · 🧪 test

**Current state:** `ReportResult` is `rows` + `series` + `meta`, and `meta` is cached with the result.
Nothing links a cell to record ids.

**Target state:** a cell carries its grouping keys; an endpoint re-runs the underlying query filtered
by them and returns records, bound to the summary's timestamp.

**Affected files (likely):** `src/services/reports/types.ts`, `src/services/reports/report.service.ts`,
`src/services/reports/report-cache.ts`, `src/services/reports/permission.ts`,
`src/routes/admin/reports.routes.ts`, `src/services/reports/definitions/`, `src/i18n/messages/{en,fa}/reports.ts`

**Sub-tasks:**

- [ ] The declared grouping-key shape on a row, and how a definition states it.
- [ ] The drill-through endpoint, paginated through the M25 baseline contract with a tiebreaker.
- [ ] The `cachedAt` binding, and the refusal response for when the moment cannot be reconstructed.
- [ ] The record-level permission check — separate from the report's own, and from the
      `personalColumnPermission` check.
- [ ] Independent organisation narrowing.

**Acceptance Criteria:**

1. **Given** a report row, **then** it carries the grouping keys that produced it in a declared shape
   — not a free-form blob a caller has to guess at.
2. **Given** a drill-through request with those keys, **then** it returns the records behind that
   cell, paginated through the baseline contract with a tiebreaker.
3. 🔴 **Given** a cell reading N, **then** the drill-through's total is **N**, asserted for at least
   one report where the number is a `COUNT` and one where it is a `SUM` over a joined table. The
   join case is where an implementation silently fans out and returns more rows than the number.
4. 🔴 **Given** the summary came from a cache written at `cachedAt`, **then** the drill-through
   answers **as at that moment**, or refuses with a specific, translatable message saying the figure
   is from `cachedAt` and the records cannot be reconstructed for it. **Answering "as at now" under
   an older number is the one outcome this task must never produce.**
5. **Given** the refusal in AC 4, **then** it is a supported response with its own shape, not a 500
   — and the panel contract states it.
6. 🔒 **Given** a caller who may run the report but not read the underlying records, **then** the
   drill-through refuses. **An aggregate is not a licence to read its inputs**, and this is the
   security heart of the task: reports are widely granted precisely because they are aggregate.
7. 🔒 **Given** a report whose drill-through would expose identifying columns, **then** the
   `personalColumnPermission` is required for the drill-through even where the summary did not need
   it (a cohort count is anonymous; the customers in the cohort are not).
8. 🔒 **Given** organisation narrowing, **then** it applies to the drill-through independently and is
   not inherited from the summary's having been narrowed.
9. **Given** a cell backed by a million records, **then** the drill-through is paginated and bounded,
   and does not materialise the set to count it.
10. **Given** a report that declares no drill-through, **then** the endpoint refuses cleanly and the
    definition needs no field to say so — absence is the default (D59.4).

**Definition of Done:**

- [ ] All ACs verified; ACs 3, 4 and 6 by integration tests, AC 3 across both a COUNT and a joined SUM.
- [ ] Sabotage: make the drill-through ignore `cachedAt` and watch AC 4 fail; drop the record-level
      permission check and watch AC 6 fail.
- [ ] The doc comment records D59.1 — recompute rather than store, and **why the honest refusal is a
      feature** — so the next reader does not "fix" the refusal into a silent fresh answer.
- [ ] No AI trace.

**Test notes:** Integration carries this task. AC 3 needs two reports, deliberately chosen: one whose
number is a `COUNT` and one that is a `SUM` over a join, because the join is where a drill-through
fans out and returns more rows than the cell claimed. AC 6 is an endpoint test with an actor who holds
the report permission and not the record one — the pair, both directions, never just the refusal.

**Risks / edge cases:** AC 4 is the one that will be traded away under time pressure, because answering "as at now"
looks right in every manual test — the cache is warm and the data has not moved. It fails exactly when
somebody is investigating something that moved, which is the only time anybody drills through.

---

### T59.3 — Anomaly alerts on the existing scheduler `effort:L` · deps: none

**Goal / why:** a number nobody opens is a number nobody acts on. The scheduler exists; what is
missing is a comparison and a threshold.

**Personas:** 🔔 notifications · 🧪 test · 🎛️ admin

**Current state:** `ReportSchedule` + `ReportScheduleRun` + `scanDueReportSchedules`, cadence
constrained in the database (`report_schedules_cadence_days_check`). The run response already carries
`comparison`.

**Target state:** an anomaly rule declared on a schedule — metric, comparison window, band — evaluated
inside the existing sweep, sending one notification through the existing engine when a run leaves the
band, and a declared re-alert behaviour that is not one alert per run.

**Affected files (likely):** `prisma/schema.prisma` (the rule on `ReportSchedule`),
`src/services/reports/schedule.service.ts`, `src/services/reports/schedule-cadence.ts`,
`src/services/notifications/*` (the event key and template),
`src/i18n/messages/{en,fa}/reports.ts`

**Sub-tasks:**

- [ ] The rule shape on the schedule, and its `validate` at write time.
- [ ] The comparison inside `scanDueReportSchedules` — **not** a second sweep (AC 8).
- [ ] The notification event key, registered like every other, plus its template and translations.
- [ ] The declared re-alert behaviour, written in the doc comment before it is coded (AC 4).
- [ ] The two silent paths: inside the band, and no baseline — each recording its reason on the run.

**Acceptance Criteria:**

1. **Given** a schedule, **then** an anomaly rule declares the metric, the comparison window and the
   band — all explicitly, with **no learned baseline and no standard-deviation model** (D59.2).
2. **Given** a run whose metric moves outside the band, **then** one notification is sent through the
   existing engine, naming the metric, both values and the band.
3. **Given** a run **inside** the band, **then** nothing is sent. Asserted, because an alerting
   feature that also sends on the quiet case is one nobody keeps enabled.
4. 🔴 **Given** the metric stays outside the band for five consecutive runs, **then** the declared
   re-alert behaviour applies and it is **not** five identical alerts. Whether it is once-until-
   recovered, or a decaying repeat, is stated in the doc comment. **An alert that repeats every hour
   is turned off, and then it is worse than never having existed.**
5. **Given** the comparison window has no data (a new shop, a new product), **then** no alert fires
   and the run records why. A division by an absent baseline must not read as an infinite rise.
6. **Given** a schedule whose report was removed from the registry, **then** the scan skips it and
   records the reason rather than failing the whole sweep.
7. 🔒 **Given** the recipients, **then** they are subject to the report's own permission — an alert
   must not deliver a figure to somebody who could not run the report that produced it.
8. **Given** the sweep, **then** it uses `scanDueReportSchedules`. **A second scheduler is a
   milestone failure**, not an implementation detail.

**Definition of Done:**

- [ ] All ACs verified; AC 3 and AC 4 by integration tests over several runs.
- [ ] Sabotage: remove the band check and watch AC 3 fail.
- [ ] No AI trace.

**Test notes:** Integration over several consecutive runs is the only shape that can test AC 4 at all —
a single run cannot show a repeat. The quiet case (AC 3) is asserted by counting notifications sent
across a run sequence and expecting zero, which is stronger than asserting one absent call. AC 5 gets
a fresh-instance fixture with no history, since an absent baseline is the state a new shop is in for
its whole first month.

**Risks / edge cases:** the pull towards a learned baseline is strong and D59.2 refuses it for a reason: a
standard-deviation model needs history the instance does not have, and it fails silently by widening
its band until nothing alerts. The second risk is the notification volume — AC 4 is the difference
between a feature operators keep and one they mute in week two.

---

### T59.4 — Annotations against a report period `effort:M` · deps: none

**Goal / why:** a number without its context is re-explained every year. "This spike was the press
feature" is the cheapest institutional memory there is, and M37's `Remark` already implements notes,
attribution, pinning and threading — so this task is a `targetType`, not a feature.

**Personas:** 🎛️ admin · 🗄️ data · 🔒 security

**Current state:** `Remark` (`schema.prisma:5554`) carries `targetType`, `targetId`, a **required**
`authorId`, `isPinned`, `threadRootId` and `parentId`. Reports have no annotation surface at all.

**Target state:** annotations stored as `Remark` rows with `targetType = "report_period"` and a period key
composed in exactly one place, returned alongside a report read for any period intersecting the
window.

**Affected files (likely):** `src/services/reports/report.service.ts`, a new `src/services/reports/annotations.ts`
(the period-key composition), `src/services/remarks/*`, `src/routes/admin/reports.routes.ts`,
`src/services/authz/catalog.ts` if a permission is needed beyond the report's own

**Sub-tasks:**

- [ ] The period key — report key + bounds + granularity — composed by **one** exported function.
- [ ] Read and write endpoints, gated by the report's own permission (AC 5).
- [ ] The intersecting-periods query, one call rather than one per period (AC 3).
- [ ] A test that survives a cache flush and a definition change (AC 2).

**Acceptance Criteria:**

1. **Given** an operator viewing a report period, **then** they can attach a note, stored as a
   `Remark` with `targetType = "report_period"` — **no new model** (D59.5).
2. 🔴 **Given** the report is re-run, its cache flushed, or its definition changed, **then** the
   annotation survives. It is against the **period**, not the run — which is the whole reason next
   year's reader finds it.
3. **Given** a report read for a window, **then** the annotations whose periods intersect that window
   come back with it, in one query rather than one per period.
4. **Given** `Remark`'s required `authorId`, **then** it is honoured — an unattributed note is
   gossip, and the model already says so.
5. 🔒 **Given** a caller who cannot run the report, **then** they can neither read nor write its
   annotations.
6. **Given** pinning and threading, **then** they work as `Remark` already defines them and are not
   reimplemented.
7. **Given** the period key, **then** its composition (report key + bounds + granularity) is declared
   in one place, because two places that compose it will eventually disagree and the annotation will
   silently attach to a period nobody reads.

**Definition of Done:**

- [ ] All ACs verified; AC 2 by flushing the cache and changing the definition between the write
      and the read, which is the only way the "against the period, not the run" claim is evidence.
- [ ] AC 7 asserted structurally: exactly one function composes the period key, because two will
      disagree and the annotation will silently attach to a period nobody reads.
- [ ] Sabotage: drop the permission check and watch AC 5 fail.
- [ ] **No new model.** The diff adds no table — asserted by there being no migration.
- [ ] No AI trace.

**Test notes:** Integration, because everything interesting here crosses the cache and the registry.
Unit for the period-key composition alone, including the boundary case of two adjacent periods, since
an off-by-one there attaches the note to the neighbouring month.

**Risks / edge cases:** the shortcut is a `ReportAnnotation` table, which looks cleaner for a day and then needs
its own pinning, threading and attribution — all of which `Remark` has and has tested. The second is
keying the annotation to a **run** rather than a period; it passes every test written on the day and
loses every note the first time the cache is flushed.

---

### T59.5 — Cohort retention `effort:M` · deps: T59.1

**Goal / why:** retention is the one question a subscription or repeat-purchase business asks that no
existing report answers. The whole difficulty is honesty about the newest cohorts, which is why D59.3
exists.

**Personas:** 📊 analytics · 🔒 security · ⚡ performance

**Current state:** `src/services/reports/definitions/` holds eleven definitions across six files; none is a cohort report, and
`ReportResult`'s row shape has never carried a triangle.

**Target state:** a cohort report defined through `defineReport` like every other, whose incomplete
diagonal is explicitly **not yet measurable** rather than zero or blank.

**Affected files (likely):** `src/services/reports/definitions/``people.reports.ts` (or a new `cohort.reports.ts`),
`src/services/reports/report-aggregate.ts`, `src/services/reports/types.ts` if the marker needs a
declared representation, `src/i18n/messages/{en,fa}/reports.ts`

**Sub-tasks:**

- [ ] The cohort query — first-order month down, periods-since across, rate over the cohort's own size.
- [ ] The not-yet-measurable marker, and its declared representation in the row shape.
- [ ] Empty cohorts present with a zero size (AC 3).
- [ ] `heavy` / `heavyAboveDays` on the existing mechanism, not a new flag (AC 6).

**Acceptance Criteria:**

1. **Given** customers grouped by first-order month, **then** the report returns a triangle: cohorts
   down, periods-since-first across, each cell a rate over that cohort's own size.
2. 🔴 **Given** the newest cohorts, **then** the cells they have not lived long enough to fill are
   marked **not yet measurable** — never `0` and never blank (D59.3). A zero shows a collapse that did
   not happen; a blank is indistinguishable from nobody returning. **Both are wrong answers with
   confident shapes**, and this AC has its own test.
3. **Given** a cohort with no customers, **then** the row is present with a zero size rather than
   absent — an absent month reads as a data gap.
4. **Given** the granularity, **then** it is declared in the definition like every other report's.
5. 🔒 **Given** the report, **then** it is aggregate and declares no personal columns; **given** a
   drill-through from it (T59.2), **then** `personalColumnPermission` is required.
6. **Given** the window, **then** the report is `heavy` above a declared number of days, on the
   existing `heavyAboveDays` mechanism rather than a new one.

**Definition of Done:**

- [ ] All ACs verified; **AC 2 has its own test and is named in the merge request** — a zero shows a
      collapse that did not happen and a blank reads as nobody returning, and both are wrong answers
      with confident shapes.
- [ ] Sabotage: return `0` for the incomplete diagonal and watch AC 2 fail.
- [ ] D59.4 honoured: if the definition needed a new **required** field, T59.1's test fails and the
      merge request argues for it rather than the field arriving quietly.
- [ ] No AI trace.

**Test notes:** Unit on the triangle assembly with a fixed clock, because "has this cohort lived long
enough" is a function of now and a floating clock makes the test pass in one month and fail in the
next. Integration for AC 6's queueing threshold. A fixture with one empty month is worth keeping — it
is AC 3 and it is the case a real dataset will produce in the first quarter.

**Risks / edge cases:** the incomplete diagonal is the whole task and it is the part that looks like a display
concern. It is not: once a `0` reaches the row shape, every consumer — export, chart, drill-through —
carries the lie forward, and no amount of front-end care recovers it.

---

### T59.6 — Notification analytics `effort:M` · deps: T59.1

**Goal / why:** the notification engine sends, and nothing measures whether any of it arrives or is read.
Without this report, tuning templates or retiring a channel is guesswork.

**Personas:** 🔔 notifications · 📊 analytics · 🔒 security

**Current state:** `NotificationDelivery` (`schema.prisma:4351`) records sends with a `failureClass` and an
`isTest` flag; `NotificationTrackingEvent` records opens and clicks under
`@@unique([deliveryId, kind, linkRef])`. No report reads either.

**Target state:** one report grouping deliveries by `eventKey` and `channelKind` — sends, deliveries,
failures by class, and **distinct-delivery** opens and clicks — with untracked channels reading as
not applicable.

**Affected files (likely):** `src/services/reports/definitions/``notification.reports.ts`, `src/services/reports/report-aggregate.ts`,
`src/i18n/messages/{en,fa}/reports.ts`

**Sub-tasks:**

- [ ] The aggregate, counting distinct deliveries rather than tracking rows (AC 2).
- [ ] Failure grouping by `failureClass` (AC 3).
- [ ] The not-applicable representation for channels that cannot report opens (AC 4).
- [ ] The `isTest` exclusion, stated in the report's description where a reader will meet it.

**Acceptance Criteria:**

1. **Given** the report, **then** it returns sends, deliveries, failures, opens and clicks per
   `eventKey` and `channelKind`.
2. 🔴 **Given** open and click counts, **then** they are counts of **distinct deliveries**, inheriting
   `NotificationTrackingEvent`'s `@@unique([deliveryId, kind, linkRef])`. A join that fans out
   reintroduces exactly what that model's comment prevents: _"somebody read this"_ becoming
   _"somebody's mail server exists"_. This has its own test with repeat tracking rows.
3. **Given** `failureClass`, **then** failures are grouped by it, because "12 failed" is not
   actionable and "12 failed: 9 invalid address, 3 provider timeout" is.
4. **Given** a channel with no tracking (SMS, push), **then** open and click read as **not
   applicable**, not as zero. A zero open rate on a channel that cannot report opens is a number that
   will be acted on wrongly.
5. **Given** `isTest` deliveries, **then** they are excluded, and the exclusion is stated.
6. 🔒 **Given** the report, **then** `recipient` — an address or a phone number — is **not** a column.
   The report is about events, not people.

**Definition of Done:**

- [ ] All ACs verified; **AC 2 has a fixture with repeat tracking rows on one delivery** — a join
      that fans out passes every test written without them.
- [ ] Sabotage: count tracking rows instead of distinct deliveries and watch AC 2 fail.
- [ ] AC 6 asserted structurally: no column exposes a recipient address or phone number.
- [ ] The `isTest` exclusion is visible to the reader, not only to the query.
- [ ] No AI trace.

**Test notes:** Integration with a deliberately awkward fixture: one delivery opened four times, one
failed with each `failureClass`, one on a channel with no tracking, and a test send. That single
fixture exercises AC 2, 3, 4 and 5 together, which is the point — each of them is a way the same
number goes wrong.

**Risks / edge cases:** the fan-out in AC 2 is the classic version of this bug and it inflates in the flattering
direction, so nobody reports it. `NotificationTrackingEvent`'s own comment already names the failure —
"somebody read this" becoming "somebody's mail server exists" — and this report is where it would
reappear.

---

### T59.7 — Block usage `effort:S` · deps: T59.1

**Goal / why:** the input for deciding which block types to retire.

**Personas:** 📊 analytics · 🎨 product · 🗄️ data

**Current state:** `EntryBlock.blockType` references the block's content type with `onDelete: Restrict`.
Nothing counts usage, so "which block types can we retire" has no answer.

**Target state:** a small report listing **every** block type — used and unused — with a usage count and a
distinct-entry count, and a description saying what `Restrict` means for deletion.

**Affected files (likely):** `src/services/reports/definitions/``catalog.reports.ts` (or a new `content.reports.ts`),
`src/i18n/messages/{en,fa}/reports.ts`

**Sub-tasks:**

- [ ] The left join **from** `ContentType`, so a zero-use type appears (AC 1).
- [ ] Both counts: total uses, and distinct entries (AC 4).
- [ ] The bounded, paginated "where is it used" list (AC 2).
- [ ] The description naming the `Restrict` consequence (AC 3).

**Acceptance Criteria:**

1. 🔴 **Given** a block type used **zero** times, **then** it **appears** in the report with a count
   of zero. This is the row the report exists for, and a `GROUP BY` over `entry_blocks` cannot
   produce it — the query is a left join **from** `ContentType` (F6). It is the first test.
2. **Given** a block type in use, **then** the count is of `EntryBlock` rows, and the report can name
   where — the entries it appears in, bounded and paginated.
3. **Given** `EntryBlock.blockType`'s `onDelete: Restrict`, **then** the report states in its
   description that a used type **cannot** be deleted, so the reader knows what the number implies.
4. **Given** block types across content types, **then** the report distinguishes a type used once on
   one page from one used a hundred times on one page — usage count and distinct-entry count are
   different questions and a retirement decision needs both.

**Definition of Done:**

- [ ] All ACs verified; **AC 1 is the first test** — a `GROUP BY` over `entry_blocks` cannot produce
      the zero row, and the zero row is the reason the report exists.
- [ ] Sabotage: change the left join to an inner one and watch AC 1 fail.
- [ ] AC 4 verified with a fixture where one type is used once across a hundred entries and another a
      hundred times on one — the two numbers must differ.
- [ ] No AI trace.

**Test notes:** Integration, with the fixture AC 4 describes, plus at least one block type used nowhere.
The unused type is easy to omit from a fixture and is exactly the row a retirement decision turns on.

**Risks / edge cases:** writing the query as a `GROUP BY` over the usage table is both the obvious approach and
the one that silently drops every row the report was built for. F6 already recorded this; the AC is
phrased so a reviewer can check the join direction in the diff.

---

### T59.8 — Membership reporting `effort:M` · deps: T59.1

**Goal / why:** M48 shipped memberships and grace periods, and nothing measures whether grace recovers
anybody. Grace conversion is the metric that says whether a shipped feature works.

**Personas:** 📊 analytics · 💰 finance · 🗄️ data

**Current state:** `Subscription` carries `graceEndsAt` and a status; M48's grace behaviour has no report
behind it. Lifetime value is computed nowhere.

**Target state:** a membership report with active members, churn, lifetime value and grace conversion,
each metric's definition written in the doc comment rather than implied by a query.

**Affected files (likely):** `src/services/reports/definitions/``people.reports.ts` (or a new `membership.reports.ts`),
`src/services/reports/report-aggregate.ts`, `src/i18n/messages/{en,fa}/reports.ts`

**Sub-tasks:**

- [ ] The four metrics, each with its numerator and denominator written out.
- [ ] The grace-conversion edge case: a subscription still in grace when the window ends.
- [ ] Currency handling for lifetime value, consistent with the money rules M50 settled.
- [ ] The doc comment carrying the definitions (AC 2).

**Acceptance Criteria:**

1. **Given** the report, **then** it returns active members, churn, lifetime value and **grace
   conversion rate**.
2. 🔴 **Given** grace conversion, **then** it is computed from `Subscription.graceEndsAt` and the
   subsequent status, and it is **the metric that says whether grace works at all** — so its
   definition (numerator, denominator, and what happens to a subscription still in grace at the
   window's edge) is written out in the doc comment rather than left in a query.
3. **Given** `autoRenew` is distinct from `status`, **then** the report does not conflate them. The
   model's own comment says this is the distinction customers complain about when a system gets it
   wrong.
4. **Given** a granted membership with no mandate, **then** it is counted as active but excluded from
   renewal metrics, and the exclusion is stated.
5. **Given** churn, **then** its window semantics are declared — churn "in September" means
   subscriptions that ended in September over those active at its start, and any other reading is
   stated if chosen.
6. 🔒 **Given** the report, **then** it is aggregate; naming a member requires the drill-through and
   its permission.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-59.1: A report of the reports** — who ran what, how long it took, how often the cache was
  cold. The input for deciding which report to optimise, and the engine can host it. · effort:S
- **IDEA-59.2: Annotations that appear on the anomaly alert.** T59.3 tells you a number moved; T59.4
  may already hold the note explaining why it moved last time. Joining them is the obvious second
  step and deliberately not the first. · effort:S
- **IDEA-59.3: Export a drill-through.** Once T59.2 exists, "give me those 43 orders as a file" is the
  next request, and M42's export engine is the home. 🔒 It is also a personal-data export path, which
  is why it is not folded in silently. · effort:M

---

## Risks & open questions

**Q59.1 — ✅ ANSWERED, 2026-09-05: yes.** Both moved to M32 and noted there. M59 is seven issues, all
backend, and "is M59 done" now has a one-word answer.

**R59.1 — T59.2 AC 4 is the one that gets traded away.** Answering "as at now" passes every manual
test, because the tester's cache is warm and the data has not moved. It fails only when something has
moved — which is the only occasion anybody opens a drill-through.

**R59.2 — T59.7 looks like the easy task and has one way to be completely wrong.** The `GROUP BY`
implementation is shorter, reads correctly, passes any test built from block types that are in use,
and silently omits the only rows the report was commissioned to show.

**R59.3 — D59.4 will be eroded politely.** Each of the four new reports has a plausible reason to want
one more field on the factory. Four polite reasons is the precedent's outcome, arrived at without
anybody deciding to. T59.1's test is what makes the fifth request visible as the fifth.

**R59.4 — #403 and #402 both touch notification volume.** An anomaly alert firing on a schedule and an
annotation notifying watchers are two new reasons for the system to mail somebody. Neither issue
mentions the other, and the metered-provider policy applies to both.

**Definition of Done:**

- [ ] All ACs verified; **AC 2's definition is in the doc comment**, because a metric whose
      definition lives only in SQL is one nobody can dispute or reproduce.
- [ ] The still-in-grace-at-the-edge case has its own test with the declared answer.
- [ ] D59.4 honoured — no new required field on `ReportDefinition` without an argument.
- [ ] No AI trace.

**Test notes:** Integration with a fixture covering each subscription outcome: renewed, lapsed, recovered
from grace, and still in grace at the window's edge. The last is the one that decides the metric's
denominator, and a fixture without it lets any of three definitions pass.

**Risks / edge cases:** lifetime value quietly means four different things and each is defensible; shipping one
without saying which is how two dashboards come to disagree. The doc comment in AC 2 is the whole
mitigation and it is the part that reads like paperwork.
