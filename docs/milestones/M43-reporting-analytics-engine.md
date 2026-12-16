# Milestone M43 — Reporting & Analytics Engine (task breakdown)

> Status: **BUILT, 2026-08-31** — fourteen of the seventeen code tasks are done and
> under test; three are deferred on milestones that have not merged. See
> `## What shipped` below and `docs/mr/feat-m43-reporting-analytics.md` for the
> full account.
>
> Issues #89–#92 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T43.<n><letter>`, where `<n>` matches the product-scope task it expands.

## What shipped

| Task   | State           | Note                                                                                                                                                                                         |
| ------ | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T43.0a | Partly answered | Calendar and timezone by #534; the freshness tolerances and the report priority order were decided by the coordinating session, not the owner, and are number edits in one place per report. |
| T43.1a | Done            | `defineReport` + registry, boot-time guards, gate on an M33 **permission** rather than a `Capability`.                                                                                       |
| T43.1b | Done            | `GET /admin/reports`, `GET /admin/reports/:key`, `GET /admin/reports/runs/:id`. The two bespoke routes are retired.                                                                          |
| T43.1c | Done            | Redis, keyed on period · timezone · calendar · organisation · scope · dataset epoch. No migration.                                                                                           |
| T43.1d | Done            | Handle + queue + `SET NX` claim, so the dedup holds against genuinely concurrent requests.                                                                                                   |
| T43.1e | Done            | Scope through the shared `scopedQuery`; unscoped reports are audited.                                                                                                                        |
| T43.1f | Done            | Tax and sales as definitions; CSV byte-identical against the retired writers as the fixture.                                                                                                 |
| T43.2a | Done            | Best sellers, by revenue and by units, with an explicit `basis`.                                                                                                                             |
| T43.2b | Done            | Unsold stock from the M38 ledger; unknown age reported as unknown.                                                                                                                           |
| T43.2c | Done            | Customer value in one grouped scan, personal columns gated.                                                                                                                                  |
| T43.2d | Done            | Unmet demand, expired holds distinguished from released ones.                                                                                                                                |
| T43.2e | Done            | Two definitions — by reason (with credited value from the notes) and by product (units only, and it says why). Volume on `raised_at`, credited value on the note's `effective_at`.           |
| T43.2f | Done            | Revenue over time; the discretionary component is an explicit zero until M39 T39.3a.                                                                                                         |
| T43.2g | Done            | Plan-and-count harness, two indexes, the analytics-store threshold.                                                                                                                          |
| T43.3a | Done            | Series contract, zero-filled, calendar-aware.                                                                                                                                                |
| T43.3b | Done            | Comparison periods, calendar-aware year.                                                                                                                                                     |
| T43.3c | Done            | On M41 T41.5a's scheduler — a third job name on one clock, no second scheduler. Grants re-resolved at RUN time, one export per recipient in that recipient's name.                           |
| T43.3d | Done            | The renderer is gone; `format=csv` and `POST /:key/export` are M42 transfer jobs. The route stayed (D42.2): it waits briefly and streams, or returns 202 with the job.                       |

## Recap — goal (from → to)

- **From:** two bespoke reports — `GET /admin/reports/tax` and `/admin/reports/sales`, implemented in
  [src/services/reports/tax-report.service.ts](../../src/services/reports/tax-report.service.ts) and
  `report-aggregate.ts` — plus **sixteen** dashboard widget modules answering "how much this month" at
  tile level. Nothing is cached, nothing runs asynchronously, and adding a report means writing an
  endpoint, a schema, a service and a cache strategy by hand.
- **To:** a report is a declaration — filters, query, shape, cache policy, permission — served by one
  generic endpoint pair, cached correctly, scoped by construction, chartable without per-report
  frontend code, exportable through M42, and deliverable on a schedule.

**Effort:** L. **Deps:** M38 T38.3 (several reports are ledger-derived and the ledger does not exist
yet), M42 T42.1 (a report worth reading is a report worth exporting), M33 (report data must respect
record and organisation scope). **Related:** M19's dashboard, which this sits beside rather than
replaces.

The registry pattern is, again, already here. `src/services/dashboard/widgets/`
([define.ts](../../src/services/dashboard/widgets/define.ts)) validates keys against a dotted
snake_case pattern, checks capabilities against `CAPABILITIES` from `src/authz/capabilities.ts`,
enforces a config schema when configurable, declares a per-widget `cacheTtlSeconds` with a
`DEFAULT_WIDGET_CACHE_TTL` fallback, and **throws at module load** so a mistake surfaces in
development rather than on an operator's dashboard. That is the contract to follow.
`src/services/dashboard/range.ts` already provides `resolveRange`, `previousRange` and
`buildDaySeries` — which is a third of T43.3 sitting there unused by reports.

## What the Quark precedent actually shows

`Modules/Reporter` is the milestone's most instructive precedent precisely because of how it turned
out.

### The finding that matters most

**The framework was built and the reports never were.** `ReporterAbstract` is a full contract —
`slug()`, `title()`, `hasPermit()`, `getValidator()`, `calendarType()`, `setParams()`, `run($save_cache)`,
`handleExport()` — with a caching table and a relations table behind it. And across the entire
57-module codebase there are exactly **two** reporters, both in `Modules/Cart`:
`OrderReporter` and `OrdersAmountsReporter`.

For contrast, the same codebase has exporters registered from **seven** different modules.

This is #92's own diagnosis confirmed from the inside: the abstraction was not the hard part. That
has a direct consequence for how this milestone is sequenced — **T43.2's six reports are the
deliverable, and T43.1's engine is the means.** An engine that ships without the set is the precedent
repeating itself, which is why the engine tasks are deliberately sized M and the report set carries
six of them.

### Take

| Finding                                                                                                                                                                 | Where                                              | Why it matters                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The cache is a table keyed on the period, not a TTL blob** — `reporter_caches(slug, type, calendar_type, starts_at, ends_at)`, with `reports.cache_id` pointing at it | `reporter_caches`                                  | A report over a **closed** period never changes, so caching it by TTL is wrong in both directions — it expires an answer that is permanent and it serves a stale answer for an open period. → **T43.1c**                                  |
| 🔑 **`calendar_type` — `jalali` or `gregorian` — is part of the cache key, and `calendarType()` is on the reporter contract**                                           | `ReporterCache.php:19`, `ReporterAbstract.php:172` | **Absent from our scope.** "Revenue by month" means different boundaries in different calendars, and this codebase is being white-labelled for a Persian-language product. A period boundary is an i18n concern. → **T43.0a**, **T43.1c** |
| **`reporter_relations(report_id, model_id, model_name)`** — the same touched-record ledger `DataTrader` has                                                             | `reporter_relations`                               | A report result that can name the records behind a number is a report an operator can act on. → **IDEA-43.2**                                                                                                                             |
| **`records_count`, `starts_at`, `ends_at`, `status` on the run**                                                                                                        | `reports`                                          | A report run is a job record, which is what T43.1d needs for the heavy ones.                                                                                                                                                              |
| **The definition declares its own validator and permission**                                                                                                            | `ReporterAbstract.php:139,148`                     | Same shape as the exporter and as our dashboard widgets. Consistent across all three.                                                                                                                                                     |

### Refuse

| Anti-pattern                                                                 | Evidence                            | Our rule                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 🔴 **Export is a method on the reporter** — `handleExport()` on the abstract | `ReporterAbstract.php:538`          | Each reporter then owns its own export behaviour, which is how two export mechanisms end up in one codebase. M42's engine already exists by then; a report **declares** its columns and the export engine renders them. → **T43.3d** |
| 🔴 **The engine without the reports.** Two reporters in six years            | `Modules/Cart/Resources/Reporters/` | Sequenced against directly: T43.2's six reports are the milestone, and each is its own issue so none can quietly not happen.                                                                                                         |

## Entry criteria

- [ ] **Owner gate T43.0a** — calendars, freshness tolerance, and which reports matter first.
- [ ] M38 T38.3 merged — T43.2b is ledger-derived and cannot be approximated from order history.
- [ ] M42 T42.1 merged — T43.3d is an integration, not a second export path.
- [ ] M33 merged — T43.1e's scoping is not an add-on.
- [ ] Owner approves this breakdown.

## Exit criteria — the milestone DoD

1. A report is added by declaring filters, a query, a shape and a cache policy — with **no** bespoke
   endpoint, asserted by adding a test-only report.
2. All **six** reports in T43.2 exist and are used. This is the milestone; the engine is not.
3. Results are cached with correct invalidation, and a closed period is never recomputed.
4. Every report respects record and organisation scope by construction, asserted by row count.
5. Every report is exportable through the M42 engine — not through a second mechanism.
6. A report can arrive by itself on a schedule, evaluated against its creator's current scope.
7. Green gate on every commit; no AI trace.

## Task dependency order

```
T43.0a (owner gate: calendars, freshness, priorities)
   │
T43.1a  the report registry and contract
   ├── T43.1b  the generic run endpoints
   │      ├── T43.1c  period-aware caching
   │      │      └── T43.1d  heavy reports as jobs
   │      ├── T43.1e  scope by construction
   │      └── T43.1f  migrate tax + sales
   │
   ├── T43.2a best sellers ·  T43.2c customer value ·  T43.2f revenue over time
   │   T43.2b unsold stock (needs M38 T38.3) ·  T43.2d unmet demand (M38 T38.6)
   │   T43.2e returns and claims (needs M40)
   │      └── T43.2g  the query-cost budget for the whole set
   │
   └── T43.3a  the series contract
          ├── T43.3b  comparison periods
          ├── T43.3d  export integration
          └── T43.3c  scheduled delivery
```

## Effort roll-up

| Task   | Effort       | Task   | Effort |
| ------ | ------------ | ------ | ------ |
| T43.0a | S (decision) | T43.2b | M      |
| T43.1a | M            | T43.2c | M      |
| T43.1b | M            | T43.2d | M      |
| T43.1c | L            | T43.2e | M      |
| T43.1d | M            | T43.2f | M      |
| T43.1e | M            | T43.2g | M      |
| T43.1f | M            | T43.3a | M      |
| T43.2a | M            | T43.3b | S      |
|        |              | T43.3c | L      |
|        |              | T43.3d | S      |

**2 L + 13 M + 3 S.** The engine (T43.1) and the set (T43.2) are separable merge requests, but
shipping T43.1 alone is exactly the precedent's failure and should not be the stopping point.

---

### T43.0a — Owner gate: calendars, freshness and priorities `effort:S` · deps: none

**Goal / why:** three decisions that shape the cache key and the sequence, and that cost a migration
if taken later.

**Personas:** 📊 Product · 🌍 i18n · 💰 Finance

**Current state:** `resolveRange` in [src/services/dashboard/range.ts](../../src/services/dashboard/range.ts)
offers `ALLOWED_RANGE_DAYS = [7, 30, 90]` with a 30-day default, and `startOfUtcDay`/`utcDayKey` bucket
strictly in **UTC**. There is one calendar and one timezone, both implicit.

**Target state:** a written decision on which calendar(s) periods bucket in and whether the boundary
follows the shop's timezone or UTC; how stale an open-period answer may be; and which of the six
reports is wanted first.

**Affected files (likely):** `docs/milestones/commerce-decisions.md`, this document.

**Two of the four are now decided — by #534, ahead of this milestone.** The timezone half was a live
defect rather than a milestone feature: the tax and sales reports bucketed in UTC, so for a shop in
any other zone every month, quarter and year boundary lost or gained its final hours. Fixing it
required answering the calendar question too, because both belong in the same key.

**Sub-tasks:**

- [x] ~~Calendar~~ — **Gregorian and Persian, per instance with a per-request override.**
      `reports_calendar` sets the default; `?calendar=` overrides it. Not per user: an accountant
      reconciling figures needs a stable instance-level answer. (#534)
- [x] ~~Period boundary~~ — **the shop's timezone**, from the `reports_timezone` setting, defaulting
      to UTC so an unconfigured instance is unchanged. The window is bounded in that zone too. (#534)
- [ ] Freshness tolerance per report family, which becomes the cache TTL for open periods.
- [ ] Priority order for the six reports in T43.2.

**Acceptance Criteria (AC):**

1. Given the calendar decision, then T43.1c's cache key includes it or explicitly does not.
2. Given the timezone decision, then the bucketing helpers are written against it rather than
   inheriting UTC by default.
3. Given the freshness tolerance, then each report family's TTL is recorded.
4. Given the priority order, then T43.2's tasks are sequenced against it.

**Definition of Done (DoD):**

- [ ] The owner has decided, in writing
- [ ] T43.1c and T43.2 rewritten against it
- [ ] No code written under this task

**Test notes:** none — this task's output is a decision.

**Risks / edge cases:** adding a calendar to the cache key later invalidates every cached result and
changes every stored period boundary. It is cheap now and expensive at any later point.

---

### T43.1a — The report registry and contract `effort:M` · deps: T43.0a

**Goal / why:** the declaration, in the house pattern, so a report is data plus a query and nothing
else.

**Personas:** 🗄️ Data · 🌐 API

**Current state:** `taxReport(query)` and `salesReport(query)` are plain functions behind hand-written
routes in `src/routes/admin/reports.routes.ts`, which sits behind `requireCapability("orders:manage")`
for the whole file. The pattern to follow is `defineDashboardWidget` — key validated against a dotted
snake_case regex, capability checked against `CAPABILITIES`, config schema required when configurable,
`cacheTtlSeconds` per widget with a default, all throwing at module load.

**Target state:** `defineReport({ key, label, capability, filterSchema, resultShape, defaultRange,
cachePolicy, series? })` with the same boot-time strictness, registered per area in modules mirroring
`*.widgets.ts`.

**Affected files (likely):** new `src/services/reports/{define,registry,types}.ts`,
`src/authz/capabilities.ts`, `src/services/reports/`.

**Sub-tasks:**

- [ ] Definition contract mirroring `defineDashboardWidget`'s strictness exactly.
- [ ] Boot-time guards: key pattern, unknown capability, missing filter schema, missing cache policy.
- [ ] Filter schema declared and validated per request, never free-form.
- [ ] Result shape: rows always, series optional.
- [ ] Per-area report modules, matching the widget file layout.

**Acceptance Criteria (AC):**

1. Given a report definition with a bad key, an unknown capability or no cache policy, then module
   load throws — asserted per case.
2. Given a registered report, then adding it requires **no** route, controller or schema change —
   asserted by registering a test-only report and running it end to end.
3. Given a filter not in the declared schema, then the request is refused rather than ignored.
4. Given the registry, then its shape matches the dashboard widget registry's conventions — stated in
   the MR.
5. Given two reports with the same key, then boot fails.
6. Given any period bucketing, then it goes through `src/services/reports/period.ts` (D43.1) — no
   report module calls `getUTCMonth()` or builds its own `Intl` formatter, asserted by a meta-test
   that greps the report modules.
7. Given a report request, then the calendar and the timezone are part of the cache key; a report
   requested in `persian` never serves an answer computed in `gregory`.
8. Given the two calendars, then a month boundary is asserted with a real straddle — a period around
   21 March must produce different totals in each calendar, not the same totals relabelled.
9. Given an order paid at `2026-02-28T23:30Z` in a shop on Europe/Rome, then it falls in the March
   bucket, not February — the defect #534 fixed, kept fixed here.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 is the milestone's structural promise and the existing widget registry tests are
the template.

**Risks / edge cases:** none large — this is a well-trodden pattern in this codebase.

---

### T43.1b — The generic run endpoints `effort:M` · deps: T43.1a

**Goal / why:** one endpoint pair the panel can drive for every report, present and future.

**Personas:** 🌐 API · 🎨 Admin experience

**Current state:** two bespoke routes, each with its own response type and its own CSV variant
(`taxReportToCsv`, `salesReportToCsv`).

**Target state:** list the reports this actor may run, with their filter schemas so the panel can
render the form; and run one by key with filters, returning rows, optional series, the resolved
period and cache metadata.

**Affected files (likely):** `src/routes/admin/reports.routes.ts`,
new `src/services/reports/report.service.ts`, OpenAPI.

**Sub-tasks:**

- [ ] List endpoint filtered by the actor's capabilities.
- [ ] Run endpoint by key with validated filters.
- [ ] Response envelope: rows, series, resolved period, cache metadata, row count.
- [ ] Pagination for row-heavy reports.
- [ ] OpenAPI describing the envelope generically.

**Acceptance Criteria (AC):**

1. Given an actor, then the list contains exactly the reports their capabilities allow — asserted with
   two actors of different capability.
2. Given a run with valid filters, then the envelope carries rows, the resolved period and cache
   metadata.
3. Given a run of a report the actor may not run, then it is 403 — not an empty result.
4. Given an unknown report key, then it is a 404 with a keyed error.
5. Given a row-heavy report, then results paginate and the total is reported.
6. Given the OpenAPI document, then the envelope is described once, not per report.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC3 versus AC1 is the standard distinction — invisible in the list, forbidden on
direct call.

**Risks / edge cases:** the current routes gate the whole file on `orders:manage`, which is too coarse
once customer and content reports exist. Per-report capabilities replace it.

---

### T43.1c — Period-aware caching `effort:L` · deps: T43.1b, T43.0a

**Goal / why:** the design decision the precedent got right and a TTL cache gets wrong in both
directions.

**Personas:** 🗄️ Data · ⚙️ DevOps

**Current state:** nothing is cached. Dashboard widgets have `cacheTtlSeconds` with a
`DEFAULT_WIDGET_CACHE_TTL` of 60 and a soft/hard refresh distinction — the right idea for a live
tile, and the wrong one for a report over last March.

**Target state:** the cache key is `(report, filters, scope, period, calendar)`. A **closed** period is
cached indefinitely because its answer cannot change; an **open** period is cached for the freshness
tolerance from T43.0a. Explicit invalidation hooks for the events that change a closed answer — a
backdated order (M39 T39.1h), a credit note issued in a later period (M40 T40.3d), a corrected
movement.

**Affected files (likely):** `prisma/schema.prisma` + migration or Redis,
new `src/services/reports/report-cache.ts`, `src/services/reports/report.service.ts`.

**Sub-tasks:**

- [ ] **Cache key including `timeZone` AND `calendar`** — non-negotiable, and the reason #534 could
      not simply be deferred into this task. A cached Esfand result served to a Gregorian request is
      a wrong number that looks right. #534 could not add this itself because **nothing is cached
      today**: the report endpoints send `Cache-Control: no-store` and read the database on every
      call, so there was no key to extend. The moment this task creates one, both fields go in it.
      Both are already on the response (`timeZone`, `calendar`), so the key is derivable from what a
      caller already sees.
- [ ] Cache key including scope — a scoped operator must never read another scope's entry.
- [ ] Closed versus open period distinction, with the boundary in the shop's zone (#534).
- [ ] Freshness TTL for open periods, per report family.
- [ ] Invalidation hooks from the events that change a closed period.
- [ ] Hard refresh bypassing the cache, as the dashboard already offers.
- [ ] Cache metadata in the response so an operator knows how old the answer is.

**Acceptance Criteria (AC):**

1. Given a report over a **closed** period run twice, then the second run does not re-query — asserted
   by query count.
2. Given a report over the **open** current period, then it refreshes after the declared tolerance and
   not before.
3. Given two operators with different scopes, then they never share a cache entry — asserted directly,
   because this is a data-leak class of bug.
4. Given a backdated order landing in a closed period, then that period's cached results are
   invalidated — asserted per invalidation hook.
5. Given a hard refresh, then the cache is bypassed and repopulated.
6. Given the response, then it states whether the answer came from cache and how old it is.
7. Given two calendars in use, then results for the same wall-clock range under different calendars do
   not share an entry.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — AC3 is a cross-tenant leak if it fails
- [ ] Docs updated; no AI trace

**Test notes:** AC3 deserves a named test. A cache key that omits scope is the single most damaging
bug this milestone can ship.

**Risks / edge cases:** "closed period" is not simply "in the past" — a backdated order or a late
credit note reopens it. AC4's hooks are what make indefinite caching safe, and they must be
enumerated per writing path.

---

### T43.1d — Heavy reports as jobs `effort:M` · deps: T43.1c

**Goal / why:** a report over a year of orders must not block a request, and the operator should not
be watching a spinner to find out.

**Personas:** ⚙️ DevOps · 🎨 Admin experience

**Current state:** both existing reports run inline. Eight queues exist in
`src/lib/queue/queues.ts` and the worker conventions are settled.

**Target state:** a report declared heavy — or one whose estimated cost exceeds a threshold — runs on
the queue. The request returns a handle; the result lands in the same cache and subsequent requests
are served from it.

**Affected files (likely):** `src/services/reports/report.service.ts`, `src/lib/queue/queues.ts`,
`src/worker.ts`, `src/routes/admin/reports.routes.ts`.

**Sub-tasks:**

- [ ] `heavy` on the definition, plus a runtime threshold.
- [ ] Queued run writing into the same cache.
- [ ] Handle endpoint reporting status and returning the result when ready.
- [ ] Deduplicate concurrent identical runs onto one job.
- [ ] Notify the requester on completion (T43.3c's delivery path).

**Acceptance Criteria (AC):**

1. Given a heavy report, then the request returns a handle without blocking and the result arrives via
   the cache.
2. Given two operators requesting the identical heavy report concurrently, then **one** job runs and
   both are served.
3. Given a completed heavy run, then a subsequent identical request is served from cache without
   queueing.
4. Given a failed heavy run, then the failure is visible to the requester with a reason.
5. Given a light report, then it still runs inline — the handle path is not imposed on everything.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 is the property that stops a slow report becoming a self-inflicted load test when
three operators open the same screen.

**Risks / edge cases:** the handle response is a different shape from the inline one. Decide whether
the envelope carries both states or the endpoint branches, and keep it consistent.

---

### T43.1e — Scope by construction `effort:M` · deps: T43.1a

**Goal / why:** an aggregate is a disclosure too. A scoped operator must see their own totals, not the
shop's.

**Personas:** 🔒 Security · 🗄️ Data

**Current state:** `loadOrders(query)` in the tax report reads orders with no actor at all — correct
today, because there is no scoping to honour, and wrong the moment M33 lands.

**Target state:** a report's query goes through the **same** scoped-query helper the list endpoints
use. A report that cannot be scoped declares so explicitly and requires a capability that says as
much — there is no silent unscoped report.

**Affected files (likely):** `src/services/reports/`, M33's scoping service,
`src/services/reports/tax-report.service.ts`.

**Sub-tasks:**

- [ ] Scope predicate applied through the shared helper, never re-implemented.
- [ ] `unscoped: true` on a definition that genuinely cannot be scoped, gated by its own capability.
- [ ] Boot-time guard: a definition is either scoped or explicitly unscoped, never neither.
- [ ] Scope in the cache key (T43.1c AC3).

**Acceptance Criteria (AC):**

1. Given a scoped operator, then the report's aggregates cover exactly the records they could have
   listed — asserted by comparing against the scoped list's row count.
2. Given a definition that declares neither scoped nor unscoped, then boot fails.
3. Given an explicitly unscoped report, then it requires its own capability and its use is audited.
4. Given the scope predicate, then it is the same code the list path uses — asserted by changing it in
   a test and observing both move.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; docs updated; no AI trace

**Test notes:** AC1 by row count, the same discipline as M42 T42.1d.

**Risks / edge cases:** aggregates hide scope leaks — a total is a single number and looks correct
whatever it summed. Comparing against the scoped list count is the only honest assertion.

---

### T43.1f — Migrate the tax and sales reports `effort:M` · deps: T43.1b

**Goal / why:** one mechanism, and the migration proves the engine can express what already exists.

**Personas:** 💰 Finance · 🧪 QA

**Current state:** `taxReport`/`salesReport` bucket orders by their tax snapshot via `bucketOf` and
`readComponents`, with dedicated CSV writers.

**Target state:** both as registered definitions producing identical output, their CSV paths replaced
by M42's export (T43.3d), and the bespoke routes retired.

**Affected files (likely):** `src/services/reports/tax-report.service.ts`,
`src/services/reports/report-aggregate.ts`, `src/routes/admin/reports.routes.ts`.

**Sub-tasks:**

- [ ] Both reports as definitions with their filter schemas.
- [ ] Output asserted identical against pre-change fixtures.
- [ ] CSV output preserved byte-for-byte, or its change documented.
- [ ] Bespoke routes retired.
- [ ] If M40 T40.2e landed, the tax report is already document-derived — do not re-derive it from
      orders here.

**Acceptance Criteria (AC):**

1. Given the migrated tax report, then its rows and totals are identical to the current
   implementation, asserted against a pre-change fixture.
2. Given the migrated sales report, then likewise.
3. Given the CSV exports, then their columns and formatting are unchanged, or the change is documented
   and versioned.
4. Given the old routes, then they are removed rather than left alongside.
5. Given M40 T40.2e merged, then the tax report reads documents and this task does not reintroduce the
   order-derived path.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** capture the fixtures before touching anything.

**Risks / edge cases:** AC5 is a real sequencing trap — M40 moves the tax report's source, and a
migration written from the current file would silently undo it.

---

### T43.2a — Best sellers `effort:M` · deps: T43.1c, T43.1e

**Goal / why:** the first question anyone asks, and the one that changes what gets bought next.

**Personas:** 📊 Product · 💰 Finance · 🗄️ Data

**Current state:** `sales.widgets.ts` answers totals at tile level. Nothing answers "which pieces".

**Target state:** by revenue **and** by units over a period, filterable by category, brand, price band
and customer group, with a series where the axis makes sense.

**Affected files (likely):** new `src/services/reports/definitions/best-sellers.report.ts`,
`src/services/catalog/`, `src/services/order/order-read.service.ts`.

**Sub-tasks:**

- [ ] Aggregate over order lines within the period, from the lines' **frozen** figures.
- [ ] By revenue and by units as separate measures on one report.
- [ ] Filters: category, brand, price band, customer group.
- [ ] Exclude drafts (M39 T39.1b) and cancelled orders, per a documented rule.
- [ ] Index support for the aggregation.

**Acceptance Criteria (AC):**

1. Given a period, then products rank correctly by revenue and by units, and the two orders differ
   where they should — asserted with a fixture where a cheap high-volume item and an expensive rare
   one compete.
2. Given a refunded order, then the documented treatment applies consistently and is stated in the
   report.
3. Given draft orders (M39), then they are excluded.
4. Given each filter, then it narrows the result correctly — asserted per filter.
5. Given the figures, then they come from the order lines' frozen net/tax, not from live catalogue
   prices.
6. Given the query, then it uses an index and its cost is within T43.2g's budget.
7. Best sellers are NET of returns (D43.2); a returned unit does not count toward rank.
8. Given any best-seller response, then it carries an explicit `basis` field naming what was counted;
   an unlabelled figure is the one that ends up in a slide meaning the other thing.
9. Given a period for which no return data exists, then `basis` says so rather than reporting gross
   silently as net.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1's competing fixture is what proves the two measures are genuinely independent.

**Risks / edge cases:** the refund treatment is a real product decision — gross sales or net of
returns. Whichever is chosen, the report must say which.

---

### T43.2b — Unsold and slow-moving stock `effort:M` · deps: T43.1c, M38 T38.3

**Goal / why:** the inverse question, and the one that ties up capital.

**Personas:** 📊 Product · 💰 Finance

**Current state:** availability is a state on the product entry; there is no days-in-stock, no
acquisition value and no movement history. M38 T38.3's ledger is what makes this answerable rather
than guessable.

**Target state:** pieces with no sale within a period, with **days in stock** derived from the
stock-in movement and acquisition value where recorded, filterable by category and price band.

**Affected files (likely):** new `src/services/reports/definitions/unsold-stock.report.ts`,
`src/services/catalog/stock-ledger.service.ts` (M38).

**Sub-tasks:**

- [ ] Days in stock from the ledger's stock-in movement, not from `createdAt`.
- [ ] Acquisition value where the movement records one.
- [ ] Slow-moving band thresholds as filters.
- [ ] Handle a piece that was returned and restocked — its clock behaviour is a documented decision.

**Acceptance Criteria (AC):**

1. Given a piece never sold, then it appears with days in stock measured from its stock-in movement.
2. Given a piece created before the ledger existed, then it is reported as unknown rather than
   measured from an unrelated timestamp.
3. Given a returned and restocked piece, then the documented clock rule applies and is stated.
4. Given the acquisition value where recorded, then it totals correctly; where not recorded, it is
   blank rather than zero.
5. Given the thresholds, then each band filters correctly.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 is the honesty rule again — do not derive a number from a proxy and present it as
measured.

**Risks / edge cases:** this report is worthless without M38 T38.3. If that milestone's gate is
refused, this task should be deferred rather than approximated from order absence.

---

### T43.2c — Customer value `effort:M` · deps: T43.1c, T43.1e

**Goal / why:** who the good customers are — and the input the dormant-customer reminder (M41 T41.5d)
needs.

**Personas:** 📊 Product · 💰 Finance · 🔒 Security

**Current state:** nothing. `users.widgets.ts` counts users.

**Target state:** orders, total and average value, first and last order date, segmented by customer
group — with the same personal-column discipline M42 T42.0a establishes, because a customer report is
personal data in aggregate form.

**Affected files (likely):** new `src/services/reports/definitions/customer-value.report.ts`,
`src/services/user/admin-user.service.ts`.

**Sub-tasks:**

- [ ] Per-customer aggregates computed in one query, not per customer.
- [ ] Segmentation by customer group and by value band.
- [ ] Personal columns declared, gated by the same capability M42 uses.
- [ ] Guest orders attributed by email where no account exists, per a documented rule.

**Acceptance Criteria (AC):**

1. Given a customer with several orders, then counts, totals, averages and first/last dates are
   correct.
2. Given guest orders sharing an email, then the documented attribution rule applies and is stated.
3. Given an operator without the personal-column capability, then identifying columns are absent and
   the aggregate still renders.
4. Given the aggregates, then they are computed without an N+1 — asserted by query count.
5. Given a scoped operator, then only customers in scope are counted.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this is personal data in aggregate
- [ ] Docs updated; no AI trace

**Test notes:** AC4 by query count, as with M42 T42.3a.

**Risks / edge cases:** guest attribution by email is a small privacy decision with a real effect on
the numbers. Document it in the report rather than only in the code.

---

### T43.2d — Unmet demand `effort:M` · deps: T43.1c, M38 T38.6

**Goal / why:** lost interest is invisible today, and it is the most actionable thing the system
knows.

**Personas:** 📊 Product

**Current state:** `Reservation` records holds and their outcomes, and M38 T38.6 adds the
back-in-stock waitlist. Neither is reported on.

**Target state:** waitlist entries and **expired** reservations by product, so "people wanted this and
could not have it" becomes a number, with a series over time.

**Affected files (likely):** new `src/services/reports/definitions/unmet-demand.report.ts`,
`src/repositories/cart/reservation.repository.ts`, M38's waitlist service.

**Sub-tasks:**

- [ ] Expired reservations by product within a period.
- [ ] Waitlist entries by product, and how many were later fulfilled.
- [ ] Distinguish a hold that expired from one released or converted.
- [ ] Series over time.

**Acceptance Criteria (AC):**

1. Given expired holds, then they count as unmet demand and released or converted ones do not —
   asserted per outcome.
2. Given waitlist entries, then they count, with fulfilled ones distinguishable.
3. Given a product with both signals, then they are reported separately, not summed into one
   ambiguous figure.
4. Given a series, then it shows demand over time at the declared granularity.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1 needs a fixture per reservation outcome.

**Risks / edge cases:** a hold that expired because the customer changed their mind is not the same
signal as one that expired because the piece was gone. If the data cannot distinguish them, say so in
the report rather than implying it can.

---

### T43.2e — Returns and claims `effort:M` · deps: T43.1c, M40 T40.1

**Goal / why:** volume and value by reason and by product — a merchandising question as much as an ops
one.

**Personas:** 📊 Product · 💰 Finance · 🎨 Admin experience

**Current state:** nothing; claims do not exist until M40.

**Target state:** claims by reason, by product and by period, with credited value, and a **return rate
per product** — returns over units sold, which is the figure that identifies a listing problem.

**Affected files (likely):** new `src/services/reports/definitions/returns.report.ts`,
`src/services/order/claim/` (M40), `src/services/invoice/` (M40).

**Sub-tasks:**

- [ ] Claims by reason and by product within the period.
- [ ] Credited value from the credit notes, not from the claim's request.
- [ ] Return rate per product against units sold in the same period.
- [ ] Distinguish accepted from rejected claims.

**Acceptance Criteria (AC):**

1. Given claims in a period, then volume and credited value are correct by reason and by product.
2. Given rejected claims, then they count in volume but contribute no credited value.
3. Given the return rate, then it is returns over units sold for the same period, and a product with
   no sales reports no rate rather than a division by zero.
4. Given credited value, then it reconciles with the credit notes for the period (M40 T40.3d).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC4 is a reconciliation assertion against M40's report, which is what keeps two
sources honest.

**Risks / edge cases:** a claim raised in one period and finalised in the next belongs to different
periods for volume and for value. Decide and state which.

---

### T43.2f — Revenue over time `effort:M` · deps: T43.1c, T43.3a

**Goal / why:** the series everyone looks at, decomposed enough to explain itself.

**Personas:** 💰 Finance · 📊 Product

**Current state:** `salesReport` gives totals for a range; `buildDaySeries` exists in the dashboard's
range helper and is not used by any report.

**Target state:** revenue by day, week or month with **discount and refund decomposition** — gross,
discretionary discount (M39 T39.3a), coupon discount, refunds, net — reconciling with the tax report
for the same period.

**Affected files (likely):** new `src/services/reports/definitions/revenue.report.ts`,
`src/services/dashboard/range.ts`, `src/services/reports/tax-report.service.ts`.

**Sub-tasks:**

- [ ] Granularity as a filter — day, week, month — bucketed per T43.0a's calendar and timezone.
- [ ] Decomposition into gross, coupon discount, discretionary discount and refunds.
- [ ] Reuse `buildDaySeries` rather than writing a second bucketing helper.
- [ ] Reconciliation test against the tax report.

**Acceptance Criteria (AC):**

1. Given a period, then the series buckets correctly at each granularity, including across a month and
   a year boundary.
2. Given the decomposition, then gross minus discounts minus refunds equals net, to the cent, in every
   bucket.
3. Given the same period, then the totals reconcile with the tax report.
4. Given coupon and discretionary discounts (M39 T39.3a), then they appear as **separate** components.
5. Given the bucketing, then it uses the shared helper — asserted, so two bucketing rules cannot
   diverge.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1's year boundary is the one found in January otherwise.

**Risks / edge cases:** AC4 depends on M39 T39.3a's separate column. If M39 has not landed, the
component is empty rather than folded into the coupon figure.

---

### T43.2g — The query-cost budget for the set `effort:M` · deps: T43.2a–f

**Goal / why:** six aggregate reports against the primary database is exactly how a healthy database
becomes a slow one. #92 defers a separate analytics store "until that stops being viable" — this task
is what tells us when.

**Personas:** 🗄️ Data · ⚙️ DevOps · 🧪 QA

**Current state:** `docs/performance-budget` conventions exist (the `performance-budget` skill), and
M30 established a performance harness. No report has a budget.

**Target state:** a declared cost budget per report, measured against a realistically-sized dataset,
with the indexes each needs created deliberately; and a documented signal for when the primary
database stops being the right home.

**Affected files (likely):** `prisma/schema.prisma` (indexes), `test/performance/`,
`docs/performance-budget.md`, `src/services/reports/definitions/`.

**Sub-tasks:**

- [ ] A seeded dataset large enough for the measurements to mean something.
- [ ] Measure each report; record its plan and its time.
- [ ] Add the indexes each needs; re-measure and record the improvement.
- [ ] Declare a budget per report and fail the harness on regression.
- [ ] Document the threshold at which a separate analytics store becomes the answer.

**Acceptance Criteria (AC):**

1. Given each of the six reports, then its cost is measured against the seeded dataset and recorded.
2. Given a report exceeding its declared budget, then the performance harness fails.
3. Given each report's query plan, then no sequential scan of a large table remains unexplained.
4. Given the indexes added, then their cost on the write path is measured too, not only their benefit
   on the read path.
5. Given the documented threshold, then it names a concrete signal rather than a feeling.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, measurements committed
- [ ] Green gate; 🔒 security cleared; `docs/performance-budget.md` updated; no AI trace

**Test notes:** AC4 matters — six reports' worth of indexes is a real cost on every order write.

**Risks / edge cases:** measuring against a small development dataset produces budgets that mean
nothing. The seeded dataset's size is the task's most important parameter.

---

### T43.3a — The series contract `effort:M` · deps: T43.1a

**Goal / why:** one chart contract, so the panel needs no per-report code — which is a large part of
why reports do or do not get built.

**Personas:** 🌐 API · 📊 Product

**Current state:** dashboard widgets each return their own shape with a per-widget config schema;
reports return rows only. `buildDaySeries` exists and produces one shape already.

**Target state:** labelled series over a time or categorical axis, with units and formatting hints, on
the same envelope as the rows. A report declaring a series is chartable generically.

**Affected files (likely):** `src/services/reports/types.ts`, `src/services/dashboard/range.ts`,
OpenAPI.

**Sub-tasks:**

- [ ] Series shape: axis type, points, label, unit, formatting hint.
- [ ] Several series on one report, for comparison and decomposition.
- [ ] Reuse `buildDaySeries` for time axes.
- [ ] Describe it once in OpenAPI.

**Acceptance Criteria (AC):**

1. Given a report declaring a series, then the envelope carries it in the declared shape.
2. Given a time-axis series, then points are complete across the range — a bucket with no data is zero
   rather than absent.
3. Given a money series, then its unit and minor-unit handling are stated so the panel formats it
   without guessing.
4. Given several series on one report, then each is independently labelled.
5. Given the OpenAPI document, then the series shape is described once.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 is what stops a chart drawing a misleading line across a gap.

**Risks / edge cases:** money in a chart is the same minor-unit trap as everywhere else. The unit hint
is not decoration.

---

### T43.3b — Comparison periods `effort:S` · deps: T43.3a

**Goal / why:** a number without a comparison is not information. `previousRange` already exists.

**Personas:** 📊 Product · 💰 Finance

**Current state:** `previousRange(range)` is in
[src/services/dashboard/range.ts](../../src/services/dashboard/range.ts) and serves the dashboard's
tiles. Reports have no comparison at all.

**Target state:** a comparison mode per run — previous period, or same period last year — returning
both series and the delta, with the year comparison aware of T43.0a's calendar.

**Affected files (likely):** `src/services/reports/report.service.ts`,
`src/services/dashboard/range.ts`.

**Sub-tasks:**

- [ ] Comparison mode as a standard filter on every report that declares a time series.
- [ ] Reuse `previousRange`; extend it for the year comparison.
- [ ] Delta computed and returned, not left to the panel.
- [ ] Calendar-aware year comparison.

**Acceptance Criteria (AC):**

1. Given previous-period comparison, then both series and the delta are returned and the delta is
   correct.
2. Given same-period-last-year, then the comparison range is correct including across a leap year.
3. Given a comparison under a non-Gregorian calendar, then the range follows that calendar's year.
4. Given a report with no time series, then comparison is not offered.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** the leap-year case is one line of fixture and catches a real class of bug.

**Risks / edge cases:** the comparison run doubles the query cost, so it must obey T43.1c's cache and
T43.2g's budget.

---

### T43.3c — Scheduled delivery `effort:L` · deps: T43.3d, T43.1d

**Goal / why:** a report that arrives is read; a report that must be remembered is not.

**Personas:** 🔔 Notifications · 🔒 Security · 🎨 Admin experience

**Current state:** nothing is scheduled. M41 T41.5a builds the reminder scheduler, and its shape is
the one to reuse rather than parallel.

**Target state:** a schedule binding a report, a filter set, a cadence and recipients. The run happens
on the queue and the result is delivered through the notification engine with the export attached or
linked. **Permission-gated at creation and evaluated against the creator's scope at run time**, so a
schedule cannot become a standing data leak when the creator's access changes.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/reports/schedule.service.ts`, `src/worker.ts`,
`src/services/notifications/events/ops.events.ts`, `src/services/export/`.

**Sub-tasks:**

- [ ] Schedule model: report, filters, cadence, recipients, creator, enabled.
- [ ] Reuse M41 T41.5a's scheduler rather than building a second one.
- [ ] Run against the **creator's current scope and capabilities**, re-evaluated every time.
- [ ] Disable the schedule when the creator loses the capability, and tell someone.
- [ ] Deliver through the notification engine with the M42 export linked.
- [ ] Recipients bounded — an internal audience, not an arbitrary address list.

**Acceptance Criteria (AC):**

1. Given a schedule, then it runs on its cadence and the result is delivered to its recipients.
2. Given the creator's scope narrowed after creation, then the next run reflects the **narrower**
   scope — asserted, because this is the standing-leak scenario.
3. Given the creator losing the report's capability, then the schedule is disabled and someone is
   notified — it does not silently keep running.
4. Given recipients, then they are bounded to the permitted audience and an arbitrary external address
   cannot be added.
5. Given a failed scheduled run, then it is reported and does not silently stop the schedule.
6. Given the delivery, then it links or attaches an M42 export rather than embedding a second
   rendering.
7. Given a schedule created twice with identical settings, then the documented behaviour applies
   rather than two silent duplicate deliveries.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — a schedule is a standing disclosure
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 and AC3 are the two that make this safe and both need explicit tests; neither is
implied by the happy path.

**Risks / edge cases:** a schedule outlives the circumstances it was created in. Re-evaluating scope
and capability at every run — rather than snapshotting them at creation — is the whole control.

---

### T43.3d — Export integration `effort:S` · deps: T43.1b, M42 T42.1

**Goal / why:** every report exportable through the **one** export engine, not through a second path
bolted onto the reporter — which is exactly what the precedent did.

**Personas:** 🗄️ Data · 🌐 API

**Current state:** `taxReportToCsv` and `salesReportToCsv` are per-report CSV writers in the report
service.

**Target state:** a report's declared columns feed M42's exporter; exporting a report is running the
export engine over the report's result. The bespoke CSV writers are removed.

**Affected files (likely):** `src/services/reports/`, `src/services/export/`,
`src/routes/admin/reports.routes.ts`.

**Sub-tasks:**

- [ ] A report's columns expressed in the exporter's column vocabulary.
- [ ] Export a report result through the M42 engine, honouring its scope and audit.
- [ ] Remove `taxReportToCsv` and `salesReportToCsv`.
- [ ] A heavy report's export reuses the cached result rather than re-running.

**Acceptance Criteria (AC):**

1. Given any registered report, then it is exportable through M42 with no per-report export code.
2. Given the migrated tax and sales CSVs, then their output is unchanged or the change is documented.
3. Given a report export, then M42's scope, audit and signed-link behaviour all apply.
4. Given a cached heavy report, then exporting it uses the cache rather than re-running the query.
5. Given the codebase after this task, then no report-specific CSV writer remains.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC5 by inspection, stated in the MR — it is the anti-precedent assertion.

**Risks / edge cases:** if M42 slips, the temptation is to keep the CSV writers "for now", which is
how the second export mechanism becomes permanent.

---

## Notifications sweep (🔔)

| Trigger                                 | To the operator                    | To ops                                           | Task   |
| --------------------------------------- | ---------------------------------- | ------------------------------------------------ | ------ |
| Heavy report ready                      | Your report is ready               | —                                                | T43.1d |
| Heavy report failed                     | Failed, with the reason            | Failure detail                                   | T43.1d |
| Scheduled report due                    | The report, with its export linked | —                                                | T43.3c |
| Scheduled run failed                    | Failed; the schedule continues     | Failure detail                                   | T43.3c |
| Schedule disabled — creator lost access | Your schedule was disabled and why | Ops record                                       | T43.3c |
| Unscoped report run                     | —                                  | Ops record — an unrestricted aggregate was taken | T43.1e |

**Explicit "no notification" decisions:** a cache miss; a light report run; a cache invalidated by a
backdated order.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-43.1 — Operator-built reports:** explicitly deferred by #92 — arbitrary dimensions and
  measures over a declared model. Declared reports first, and this only once the set proves what
  people actually ask for · target — · effort XL.
- **IDEA-43.2 — Drill-through to the records behind a number:** the precedent's `reporter_relations`
  links a run to the records it counted. A best-sellers row that opens the orders behind it is what
  makes a report usable rather than merely informative · target M43 follow-up · effort M.
- **IDEA-43.3 — Margin reporting:** needs cost of goods, which is **IDEA-38.2**. Revenue without cost
  answers half the question a business is asking · target after M38 · effort M.
- **IDEA-43.4 — Cohort retention:** customers grouped by first-order month, tracked forward. The
  customer-value report (T43.2c) has the data; the presentation is the work · target M43 follow-up ·
  effort M.
- **IDEA-43.5 — Report annotations:** an operator notes "this spike was the press feature" against a
  period, so next year's reader has the context. M37's remarks give the mechanism · target M43
  follow-up · effort S.
- **IDEA-43.6 — Anomaly alerts:** notify when a metric moves beyond a threshold, rather than waiting
  for someone to open the report. The scheduler from T43.3c is most of it · target M43 follow-up ·
  effort M.
- **IDEA-43.7 — A separate analytics store:** deferred by #92 until the primary database stops being
  viable. T43.2g defines the signal; this is what happens when it fires · target — · effort XL.
- **IDEA-43.8 — Jalali calendar support across the product:** if T43.0a says reports need it, the
  question does not stop at reports — order dates, invoices and the panel all raise it · target M23
  white-label · effort L.
- **IDEA-43.9 — Report favourites and landing views:** an operator pins the three reports they
  actually use. Saved views (M42 T42.1h) already model the filter half · target M32 · effort S.
- **IDEA-43.10 — Per-report freshness display:** show "as at 09:14" beside every figure. T43.1c
  already returns the metadata; this is a panel contract making sure it is shown · target M32 ·
  effort S.

## Decisions taken, 2026-08-30

### D43.1 — Calendars and timezone are ALREADY DECIDED in code. Reuse them; do not invent a second answer.

Both open questions were settled by #534 and the answer lives in
[src/services/reports/period.ts](../../src/services/reports/period.ts):

```ts
export type ReportCalendar = "gregory" | "persian";
export const DEFAULT_REPORT_CALENDAR: ReportCalendar = "gregory";
```

and bucketing runs through `Intl` with the shop's **own timezone**, not UTC. That module also carries
the argument for why, and it is worth reading before touching anything here: a report GROUPS by
period, and grouping is calendar arithmetic that happens while the rows still exist. Once the response
says `{period: "2026-03", netMinor: …}` a client can relabel the period but cannot re-sum it. Farvardin
1 falls around 21 March, so a Persian month straddles two Gregorian months and the totals genuinely
differ — they are not the same numbers with different labels.

So M43 **imports** `period.ts` rather than deciding again. Concretely: the calendar and the timezone
are part of every cache key, a report requested in one calendar never serves a cached answer computed
in another, and no report module may call `getUTCMonth()` or construct its own formatter.

The timezone half was a live defect before #534, not a nicety: an order paid at `2026-02-28T23:30Z` is
1 March in Rome and was being filed under February — which moves revenue between VAT filing periods,
silently.

**Folded into:** T43.1a AC7-AC10.

### D43.2 — Best sellers are NET of returns, and the payload names its basis.

Both are defensible and the document is right that only one can be the number on the screen. Net wins:
a best-seller list that counts returned units overstates exactly the products whose returns are the
signal worth seeing, and "our best seller" driving a buying decision should not be a number inflated
by items that came back.

Gross remains available, and the response carries an explicit `basis` field rather than relying on a
label in a UI nobody controls from here — an unlabelled figure is the one that ends up in a slide
meaning the other thing.

Where return data does not exist for a period, the basis says so rather than silently reporting gross
as net.

**Folded into:** T43.2a AC6-AC8.

## Risks & open questions

1. **The precedent's lesson is the sequencing lesson.** Quark built this exact framework and shipped
   **two** reports in six years, against exporters in seven modules. T43.2's six reports are the
   milestone; the engine is the means. Shipping T43.1 alone would repeat it precisely.
2. **A cache key without scope is a cross-tenant leak.** T43.1c AC3 is the single most damaging bug
   available here and deserves its own named test.
3. **"Closed period" is not "in the past".** A backdated order (M39 T39.1h) or a credit note issued
   later (M40 T40.3d) reopens it. The invalidation hooks must be enumerated per writing path, not
   assumed.
4. **Six aggregate reports against the primary database is a real cost.** T43.2g measures it and
   defines the signal for when a separate store becomes the answer, instead of leaving that to be
   discovered.
5. **This milestone depends on three others for its data.** T43.2b needs M38's ledger, T43.2d needs
   M38's waitlist, T43.2e needs M40's claims. Each should be deferred rather than approximated if its
   dependency slips — an approximated report is worse than a missing one because someone will act on
   it.
6. **Open question:** which calendar(s)? It belongs in the cache key and in every period boundary, and
   it is cheap now and expensive later.
7. **Open question:** does a period boundary follow the shop's timezone or UTC? "Yesterday's revenue"
   differs by hours, and the dashboard currently answers UTC by default rather than by decision.
8. **Open question:** are best sellers gross or net of returns? Both are defensible; only one can be
   the number on the screen, and it must be labelled.
