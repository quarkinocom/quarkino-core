## Summary

**M43: a report stops being an endpoint and becomes a declaration.** Filters, a query, a
shape, a cache policy and a permission — served by one generic endpoint pair, cached by
period rather than by TTL, scoped by construction, chartable without per-report frontend
code, and exportable through a single renderer.

Sixteen commits, **fourteen of the seventeen code tasks**. Three are deferred on milestones
that have not merged, each named below. **490 test files / 4204 tests green**, 502 endpoints,
typecheck / lint / format / inventory / bundle-map clean.

The precedent is the reason for the shape of this MR. Quark built this exact framework —
`ReporterAbstract`, a cache table, a relations table — and shipped **two** reporters in six
years, against exporters in seven modules. The abstraction was never the hard part. So the
engine tasks are small and **five new reports ship with it**.

## What landed

| Task            |                                                                             |
| --------------- | --------------------------------------------------------------------------- |
| **T43.1a** #381 | `defineReport` + registry, every guard throwing at module load              |
| **T43.1b** #382 | `GET /admin/reports`, `/:key`, `/runs/:id` — the two bespoke routes retired |
| **T43.1c** #383 | Period-aware cache: closed vs open, keyed on scope, zone, calendar, epoch   |
| **T43.1d** #384 | Heavy runs on the queue, deduplicated by an atomic claim                    |
| **T43.1e** #385 | Scope through the shared helper; unscoped runs audited                      |
| **T43.1f** #386 | Tax + sales as definitions; CSV byte-identical                              |
| **T43.2a** #387 | Best sellers, by revenue and by units, with an explicit `basis`             |
| **T43.2b** #388 | Unsold stock from M38's ledger                                              |
| **T43.2c** #389 | Customer value, one grouped scan, personal columns gated                    |
| **T43.2d** #390 | Unmet demand — expired holds and waitlist joins, never summed               |
| **T43.2f** #392 | Revenue over time, decomposed and reconciling with tax                      |
| **T43.2g** #393 | The query-cost budget, two indexes, the analytics-store threshold           |
| **T43.3a** #394 | The series contract, zero-filled and calendar-aware                         |
| **T43.3b** #395 | Comparison periods, including a Persian year                                |

## Deferred, each on the milestone that unblocks it

| Task                          | Blocked on           | Why it is not approximated                                                                                                                                                                                                                                                                   |
| ----------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T43.2e** returns and claims | **M40**              | Claims do not exist. Deriving a return rate from order history would produce a number somebody would act on, and the breakdown is explicit that an approximated report is worse than a missing one.                                                                                          |
| **T43.3d** export integration | **M42 T42.1**        | Its seam is built and is the anti-precedent assertion: a report **declares** its columns and ONE renderer drives them. `taxReportToCsv` and `salesReportToCsv` are deleted; no report-specific CSV writer remains. T43.3d swaps the renderer for M42's engine and no declaration moves.      |
| **T43.3c** scheduled delivery | **M42 + M41 T41.5a** | Needs T43.3d for the attachment and M41's scheduler for the cadence. Building a second scheduler here is what the brief forbids. The control it will need — re-resolving the creator's grants at RUN time rather than snapshotting them — is already built and used by the heavy-run worker. |

**M39 T39.3a** has not landed either, so revenue over time carries
`discretionaryDiscountMinor` as an explicit zero with a note naming it, rather than folding
discretionary discounts into the coupon figure.

## The three decisions that cost real thought

**The gate is a permission, not a `Capability`.** The widget registry checks against the
coarse enum because that is what existed when it was written; the routes have moved on. Gating
reports on the enum leaves exactly one usable value — `orders:manage` — which is the problem
T43.1b names: an operator who may read the stock report would first have to be given the right
to read the shop's revenue. Reports declare `orders.report`, `users.report`,
`inventory.report`. The catalog already declares all three, so **no catalog change**.

The route therefore declares no permission of its own, because it cannot: a route-level guard
can only name one, and the gate is per report. Enforcement moved one layer in, to the same
`permissionGranted` a guard would have used — the `timeline.confirm` precedent, applied to a
registry of reports. The list contains exactly what the caller may run; running one they may
not is a 403 rather than an empty result. **This leaves the Permission column empty on those
three inventory rows**, where the generated doc reads an empty cell as "still on the coarse
capability gate". It is a third case the inventory has no vocabulary for; flagged rather than
papered over with a misleading single permission.

**The cache is Redis, and there is no new model.** A TTL is wrong in both directions: a closed
period's answer is permanent and a TTL throws it away; the open period changes constantly and
a TTL serves it stale. The key is `report · filters · granularity · window · timezone ·
calendar · organisation · record scope · dataset epoch`, and invalidation is an epoch bump
from the writing paths that reopen a closed period, enumerated in `invalidation.ts` rather
than assumed. That decision means **M43 adds no Prisma model and its only migration is two
indexes** — no `personal-data.ts` entry, no `scoped-tables.ts` entry, and nothing for the
coordinator to sequence against another milestone's schema.

**Best sellers say what they counted.** D43.2 decides net of returns, and per-product return
attribution needs M40. So a window with no refund honestly reports `net_of_returns` — gross
and net are the same figure when nothing came back — and a window with refunds reports
`gross` and names M40 as what is missing. An unlabelled figure is the one that ends up in a
slide meaning the other thing.

## The defects this found

**`permissionGranted` refuses a suffixed grant → #551.** It passes the raw grant to
`grantCovers`, which splits on `.`, so `orders.report:all_orgs` never matches
`orders.report` — while `scopeFor` and `orgScopeFor` both call `parseGrant` first. A role
holding only a scoped grant would be refused at every route gate. Latent today because
`permissionsForCapabilities` still emits unsuffixed grants; reachable the moment a role
carries one, which is exactly what T43.1e is about. **The shared files are untouched.**
`src/services/reports/permission.ts` asks the question through `scopeFor` instead, names #551,
and says to delete itself when the real fix lands.

**The heavy-run dedup did not hold under real concurrency.** Written sequentially it passed;
written as one `Promise.all` — which is the case AC2 is about, three operators opening the
same screen — both callers read "nothing here" and both enqueued. The claim is `SET NX` now,
so exactly one wins. BullMQ's `jobId` remains the second line, but the property holds because
this code arranges it rather than because a library behaves that way.

**Four report reads took a `where` fragment their caller had built.**
`organization-scope-reads.test.ts` flagged all four and was right to: "a parameter is not a
control" is the defect M33 T33.3c added a rule to catch. They take the helper's inputs now and
call `whereForOrg`/`sqlForOrg` themselves. `loadUnitLabels` gained a narrowing it never had —
the ids came from a narrowed read, but a lookup that trusts its argument discloses a code to
anybody who can get an id into the list.

## Guards, verified against the broken code

Every one of these was watched failing before it was trusted:

- each boot guard in `defineReport`, disabled in turn — the scope guard and the free-form
  filter-schema guard both failed naming the definition and the problem;
- the unmet-demand expiry comparison replaced with "any released hold" — AC1 failed;
- the unsold-stock clock ordering flipped to earliest-first — the returned-piece case
  reported four hundred days instead of three;
- personal-column stripping removed — customer value handed an operator without
  `users.export` the identities.

## The tests worth reading

`test/integration/report-engine.test.ts` registers a report that exists **only inside the
test** and drives it through the same endpoints. That is the milestone's structural promise
asserted rather than claimed: no route, no controller, no response schema, no cache strategy.

Its cross-scope case is the one that matters most. A cache key without the scope hands one
operator another organisation's totals, and an aggregate hides that better than a list does —
a total is one number and looks correct whatever it summed. Both sides assert numbers the test
set up, and a run counter proves neither was served the other's entry.

`test/integration/report-set.test.ts` is about the figures, against fixtures whose right
answer is arithmetic the test did. `report-columns.test.ts` reproduces the two **retired** CSV
writers verbatim as the pre-change fixture and compares byte for byte — "unchanged" is only
meaningful against what it replaced.

## Performance

`test/performance/report-query-budget.test.ts` measures **plans and query counts**, not p95.
Autocannon is serial by design and three suites on one machine describe the machine rather
than the query; a latency ceiling also passes on a fast box with a sequential scan still in
it. A plan and a count do not move with the machine, and the query count is exact — a report
is a fixed number of statements whatever the volume, so any growth in one is an N+1.

Measured against 6,000 orders / 12,000 lines / 800 units / 2,400 movements, `ANALYZE` first:

```
tax 1q/69ms · sales 1q/49ms · best sellers 2q/38ms · revenue 1q/57ms
customer value 1q/15ms · unsold stock 1q/10ms · unmet demand 3q/23ms
write: 500 orders 138ms (0.28ms each, with both new index entries)
```

Two indexes, both plain b-trees on columns that already exist —
`orders (organization_id, paid_at)` and `order_lines (product_entry_id)`, the latter of which
had no index at all. The write-path figure is recorded as what it is: a measurement with the
indexes present, not a controlled before/after, which needs a quiet machine.

`docs/endpoints/perf/M43-report-query-budget.md` carries the numbers and the four concrete
signals for when IDEA-43.7's separate analytics store becomes the answer.

## Registries touched

| File                                                                            | Change                                                                                                                                       |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma` + migration                                              | **Two indexes only.** No model.                                                                                                              |
| `src/services/authz/catalog.ts`                                                 | **Untouched** — `orders.report`, `users.report` and `inventory.report` already existed.                                                      |
| `src/services/privacy/personal-data.ts` · `scoped-tables.ts`                    | **Untouched** — no new model.                                                                                                                |
| `src/i18n/messages/{en,fa}/report.ts`                                           | New domain file per locale + one import and one array entry each.                                                                            |
| `src/services/audit/audit.service.ts`                                           | Appended `ReportUnscopedRun` and target type `Report`.                                                                                       |
| `src/lib/queue/*` + `src/worker.ts`                                             | Appended `QueueName.ReportRun`, `reportRunQueue`, one worker.                                                                                |
| `src/utils/tiny-schema.ts` (new) + `dashboard/widgets/{config-schema,types}.ts` | The shared coercion table, in its **own first commit** so it can be reviewed and merged independently. Names unchanged, behaviour unchanged. |
| `test/helpers/queue-mocks.ts`                                                   | Appended `reportRunQueue`.                                                                                                                   |
| Generated artefacts                                                             | Regenerated, **in their own commit**, never hand-edited.                                                                                     |

**Pinned counts:** none changed. **Endpoint count 501 → 502** (two bespoke routes removed,
three generic ones added). The new endpoints fall inside T30.45's existing `/admin/reports`
include, so **no bundle was added or renumbered**. The `502` literal in the generated M30
section stacks silently with M39 and M45 — regenerate on the merged tree rather than trusting
any lane's copy.

## Not done, deliberately

- The four **notification events** in the milestone's sweep ("your report is ready", "failed",
  the two schedule ones). They all address the REQUESTER rather than the ops inbox, which is
  T43.3c's per-recipient delivery path, and that is deferred. The handle already carries the
  status and the failure reason, which is what T43.1d AC4 asks for.
- **Scenario documents** under `docs/endpoints/scenarios/`. Those belong to M30 bundle T30.45,
  which owned the two routes these replace and still owns the three that replace them; their
  inventory rows carry the same `☐ scen` state they did before.
- **T43.0a's owner gate is only half answered.** The calendar and timezone halves were settled
  by #534 and are honoured. The freshness tolerances and the report priority order were
  decided by the coordinating session, not the owner — every value is a named constant beside
  its definition, so an override is a number edit.

Closes #92
Closes #381
Closes #382
Closes #383
Closes #384
Closes #385
Closes #386
Closes #387
Closes #388
Closes #389
Closes #390
Closes #392
Closes #393
Closes #394
Closes #395
