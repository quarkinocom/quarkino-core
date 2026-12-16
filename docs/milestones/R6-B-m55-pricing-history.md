# R6-B — M55, Pricing History, Coupon Rulebooks & Demand Signals

**Read `docs/milestones/lane-contract.md` and `docs/milestones/R6-round.md` first.**

## What this milestone is

Three subjects that share a spine: **what the catalogue costs, what may discount it, and what the
demand for it actually is.**

| issue    |        |                                                                   |
| -------- | ------ | ----------------------------------------------------------------- |
| **#556** | high   | Price history — what a thing cost, over time                      |
| **#555** | medium | Coupon rulebooks: shared rules, a safe draft, a reusable audience |
| **#429** | medium | Price-drop and back-in-stock alerts from favourites               |
| **#426** | medium | Trending content — views over a rolling window                    |
| **#434** | medium | Bot and crawler classification                                    |
| **#666** | medium | Best sellers net of returns, by units                             |
| **#250** | low    | Seasonal availability (`sale_period`)                             |

## Start with #556, and the reason is not priority — it is arithmetic

**Price history cannot be backfilled.** Every week that passes without capture is a week permanently
absent from every chart anyone will ever draw. Nothing else in this milestone has that property, and
no amount of later effort recovers it.

So **the capture half ships first, before the surface that reads it.** A chart with two weeks of data
is more valuable than a perfect chart designed for six months and started in six months.

Verified against the tree before this brief was written: there is **no** price-history model, and
`EntryPrice` is **not** in `src/services/history/registry.ts`. So today, when a price changes, the old
value is gone.

### The owner has decided the shape: a periodic aggregate

Min, max, open, close per entry per currency per period — Quark's `StockAggregate`, not a change log.
The reasoning, so you do not re-litigate it: **`ChangeRecord` already answers "who changed it and
when"**, and a second audit log would restate it at unbounded cost. The aggregate is bounded and
chart-ready, which is what the question is actually about.

It follows that the aggregate is produced by a scheduled job and **M43's report registry is its
consumer** — a declared report, like every other, not a bespoke endpoint.

## #429's classification is decided, and today's #671 is why it was asked

**Price-drop and back-in-stock alerts are `transactional`, not marketing.** The person put the item
in their own list and asked for exactly this news; requiring marketing consent would mean the people
who most wanted it never get it.

That is precisely the defect **#671** turned out to be — two membership reminders declared
`transactional: false`, so `consent.ts` gated them on marketing consent and the members who needed
them most never received them. **Do not reproduce it here.** Turning these alerts off is done from the
list itself, which is the honest control.

And per M51's work landing before you: **every event declares a `group`**, refused at module load, and
the group carries the `mandatory` and `marketing` classifications for its members. Choose the group
deliberately and say why in the MR — it is a product decision wearing a taxonomy's clothes.

## Things that will bite

**#555 is the largest and its risk is a migration, not a feature.** Existing coupons must each get a
rule row, and **redemption must keep reading the rules frozen at redemption time** — a coupon whose
rules changed after an order was placed must not retroactively change that order. That is the same
invariant M29's rules-snapshot work established and #10's capstone asserts; do not weaken it.

The audience half is the interesting one, and the issue's own advice is to **reuse `SavedView`** —
which already stores named, reusable query definitions — rather than adding a bespoke `CouponQuery`.
Weigh it before you build; a second saved-query mechanism is a second thing to keep correct.

**#666 is smaller than it reads, and the code already names it.** `commerce.best_sellers` currently
answers `net_of_returns` **only when the window holds no refund at all**, and falls back to `gross`
the moment there is one — verified in `src/services/reports/definitions/commerce.reports.ts`, where
the comment says per-product return attribution needs M40's claims. Those claims now exist. The task
is to do it **by units**, as the issue title says.

**#434 changes numbers that already exist.** Filtering crawlers out of view counts makes every
historical figure incomparable with every new one. Say how you handle the discontinuity — a flag on
the series, a start date, something — rather than letting a chart bend and nobody know why.

**#426's rolling window is a cache question as much as a query.** "Popular now" recomputed per request
over a view table is the shape that looks fine in development and falls over on the day it matters.

## Registries and the standing checklist

The price aggregate and the coupon rule are **new models**: `scoped-tables.ts`, `personal-data.ts`
(state the classification even when the answer is "none"), `retention/policy.ts`, `model-copy.ts` if
it points at `entries`, `history/registry.ts` only if you decide it should be tracked — and a **row
factory** in `organization-leakage-matrix.test.ts` if `scopingColumns()` yields them.

⚠️ **And the seventh registry, which no checklist named until today:** if you classify a model
`export: "full"` in `personal-data.ts`, `test/integration/export-bundle.test.ts` obliges the export
bundle to render it or defer it — and **the map entry is half the work.** The fail-closed test checks
only the declaration; the bundle is hand-written. Add the entry, write the rendering, and assert the
rows actually appear.

**New queues** need **two** entries in `test/helpers/queue-mocks.ts` — unless you can ride M43's
existing scheduler, which two milestones have now done rather than adding a second clock.

## Start

`/do-milestone M55` — breakdown into `docs/milestones/M55-pricing-history-demand.md`, task ids
`T55.n`. Present it and wait for approval. **Sequence the #556 capture first** and say so in the
breakdown.
