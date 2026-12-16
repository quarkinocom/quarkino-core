# Milestone M55 — Pricing History, Coupon Rulebooks & Demand Signals (task breakdown)

> Status: **approved — all ten decisions ruled 2026-09-02 (see `## Decisions taken`).** Read
> `docs/milestones/lane-contract.md` and `docs/milestones/R6-B-m55-pricing-history.md` first.

## Recap

|                      |                                                                                                                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Goal**             | From a catalogue that forgets what it charged, discounts it cannot version, and view counts it cannot trust — to a bounded price series, a coupon whose rules are a versioned, reusable, frozen-at-redemption object, and demand figures that say what they measured. |
| **Issues**           | #556 (high), #555, #429, #426, #434, #666 (medium), #250 (low)                                                                                                                                                                                                        |
| **Depends on**       | M40 claims (#666), M43 report registry + scheduler (#556, #666), M44 visits (#426, #434), M51 notification groups (#429), M29 rules-snapshot invariant (#555)                                                                                                         |
| **Blocks**           | Nothing in this round. #673 (M57) may want the same price resolver — see Risks.                                                                                                                                                                                       |
| **Effort**           | 6 × L-equivalent tasks over 15 sub-tasks; #555 is roughly a third of it                                                                                                                                                                                               |
| **Migrations**       | `20260903200000`–`20260903209999`                                                                                                                                                                                                                                     |
| **Bundle ids**       | `T30.140`–`T30.144`                                                                                                                                                                                                                                                   |
| **Database / Redis** | `qc_r6b` / `qc_r6b_test`, Redis `6395`                                                                                                                                                                                                                                |

## Entry criteria

1. `origin/main` at or after `1efe2326`, with M53's MR 1 (`resetDatabase()` from `pg_class`,
   `clearMocks: true`, the wider organisation-scope corpus) already in the base.
2. `node scripts/worktree/db.mjs create qc_r6b qc_r6b_test` and the Redis container up on 6395.
3. `test/harness/worker-isolation.test.ts` passes **before** the suite is ever run.
4. Epic issue: **there is no epic issue for M55** — the milestone holds seven issues and no parent.
   See "Decisions requested", D-0.

## Exit criteria (the milestone DoD)

- Every AC below is verified by a test, or reported unmet with the reason. An AC that could not be
  verified is reported unverified, never as met.
- Full gate green, unpiped, with `EXIT=` read per command (lane contract §6).
- Every new model classified in `personal-data.ts`, `scoped-tables.ts`, `retention/policy.ts`, plus a
  row factory in `organization-leakage-matrix.test.ts` where `scopingColumns()` yields it.
- Every guard verified by breaking the code and watching the named assertion fail — **committed
  first, restored with `git checkout --` on a clean tracked file, `sha256sum` before and after.**
- Every pinned count moved is reported with both values.
- `docs/mr/<branch>.md` written in the same commit as the work it describes.
- No AI trace anywhere.

---

## What the Quark precedent actually shows

**`StockAggregate`** (`tools/project-mcp/knowledge/18-quark-api-surface.md`): per entry, per currency,
per period — `price_min`, `price_max`, `price_start`, `price_end`, `price_average`. Deliberately an
aggregate rather than a change log. The owner has adopted this shape for #556 and it is not to be
re-opened.

**`CouponCode` / `CouponRulebook` / `CouponDraftRulebook` / `CouponQuery`** — four models. The part
that reads as hard-won is the _draft rulebook existing as its own model_: somebody needed to edit a
running promotion and could not. The part this breakdown declines to copy is `CouponQuery`, because
`SavedView` already stores named, reusable query definitions here — and, separately, the
_draft-as-its-own-model_ shape, for the reason in D-2 below.

**`sale_period` on the ware** — a unit available only in a date window without unpublishing the
product. Directly transferable to `ProductUnit` (#250).

## What the wider practice says

Cited because the owner's rule (2026-08-22) makes research a step of the work, not a mood.

**Price history — OHLC bars, and the honesty of a sampled bar.** The standard shape for "what did
this cost over time" is exactly the aggregate the owner chose: a raw event stream downsampled into
open/high/low/close bars per period, materialised so a chart is one indexed read. TimescaleDB's
market-data pipeline is the canonical write-up: raw ticks, then _continuous aggregates_ that are
maintained rather than recomputed, because recomputing bars from ticks on every read is what falls
over. ([TimescaleDB: ticks to OHLC candles](https://tradermade.com/tutorials/6-steps-fx-stock-ticks-ohlc-timescaledb))
The practice also warns about the failure mode this milestone must avoid: **a bar built by polling
is an approximation bounded by the sample rate**, and one built from the change events is exact.
That argues for capture on the write path plus a sampler for the time-triggered changes — which is
D-1's recommendation. The trade-off literature (raw log = flexibility at storage cost; pre-aggregate
= cheap at the cost of granularity) is why the row records `samples` and the report says how it was
derived. ([Managing price data](https://blog.davidesteban.dev/managing-price-data-on-mongo-db))
Where practice and this repo differ: practice reaches for a time-series database. **We are not going
to add one for one series.** A sparse daily bar in Postgres, indexed on `(entry, currency, day)`, is
the same data model without a second datastore to operate — and this repo's `EntryVisitDaily`
already runs that pattern successfully.

**Bot classification — the dual-pass method, and it is the allow-list argument again.** The IAB/ABC
International Spiders & Bots List is the industry reference, and its published best practice is
explicit: a user-agent must match the **valid-browser allow-list** and not match the bot deny-list to
count as a human, and **a user-agent matching no allow-list entry must be treated as a bot.** The IAB
US recommends the _dual-pass_ method (include valid browsers, then exclude remaining robots) over the
single-pass "exclude known robots only".
([IAB/ABC Spiders & Bots best practices](https://www.iab.com/wp-content/uploads/2019/06/IAB_SpidersBots_Best_Practices_2019.pdf),
[Snowplow's IAB enrichment](https://docs.snowplow.io/docs/pipeline/enrichments/available-enrichments/iab-enrichment/))
This lands exactly on the lane contract's own finding — M50 measured a denylist passing 15 of 17
cases that an allow-list passed, with only the _novel-kind_ test separating them. So the
specification of #434 **is** the test for an agent nobody has ever seen. The list itself is a
licensed monthly subscription we do not hold; the practical open-source stand-in is
[`isbot`](https://github.com/omrilotan/isbot), a maintained pattern set — see D-4 on whether to take
the dependency or vendor a pattern file.

**Promotion engines — the code is not the promotion.** Every mature engine separates the _code_ (a
string a customer types) from the _promotion/price rule_ (type, value, window, conditions), and
Shopify keeps discount codes and automatic discounts as separate concepts over one rule object.
([Shopify Plus vs Adobe Commerce price rules](https://bemeir.com/articles/shopify-plus-scripts-vs-adobe-commerce-price-rules-promotion-engines-compared/),
[Building a flexible discount engine](https://medium.com/@sammyasopa/building-a-flexible-discount-engine-b9f4fba3af51))
That is #555's whole thesis and it needs no further argument. What practice does **not** generally
solve is safe mid-campaign editing; the shapes that do are versioned rule objects with a pointer
swap, which is D-2.

**Trending — a hopping window over a materialised series, not a sliding window per request.**
The literature is consistent: sliding windows recomputed per event give maximum granularity at high
computational cost, while **hopping windows advance by a fixed interval and trade bounded staleness
for a fraction of the work**; and rolling-window popularity is preferred to all-time precisely
because it forgets.
([Fixed vs rolling window](https://metricgate.com/blogs/fixed-vs-rolling-window-time-series/),
[Sliding windows for real-time trend analysis](https://sdcourse.substack.com/p/day-47-sliding-windows-for-real-time),
[What does "popular" really mean](https://medium.com/froomle/what-does-popular-really-mean-7acfc2eff694))
Exponential decay is the recommended refinement over a hard window — it never fully discards
history — and it is deliberately **not** in this milestone's scope: it is one arithmetic change to a
materialised score and it is filed as an idea rather than smuggled in.

---

## Decisions already taken by the owner — not to be re-opened

| ref       | decision                                                                                                                                                                                        |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#556**  | Price history is a **periodic aggregate** (min/max/open/close per entry per currency per period), **not** a change log. `ChangeRecord` already answers who changed it and when.                 |
| **#556**  | **The capture half ships before the surface that reads it.** History cannot be backfilled.                                                                                                      |
| **#429**  | Price-drop and back-in-stock alerts are **`transactional: true`**, not marketing. No consent gate. Turning them off is done from the list itself.                                               |
| **#666**  | Best sellers may go net of returned **units** and may **not** go net of per-product returned **value** — `ClaimItem.lineGrossMinor` is the claim's _request_ value and T43.2e AC2 rules it out. |
| **round** | The milestone opens one MR. The lane pushes; **the lane does not merge.**                                                                                                                       |

## Decisions taken

All ten were ruled by the coordinator on 2026-09-02, before any feature code was written. Each is
recorded with the reason it was ruled that way and, where the ruling added a condition, the condition
is folded into the acceptance criteria of the task it affects.

**D-0 — no epic; claim per issue.** Checked rather than assumed: `issue-status.mjs claimed` shows the
other four lanes holding individual issues and no epic among them. An epic would not have helped the
real problem anyway — **GitLab executes a long `Closes` list partially**, and this round it went
9/12, 4/7, 4/11, 4/9 and 4/4. So the closing rule needs no mechanism: **after the merge, diff the
merge request's refs against what actually closed and close the remainder by hand. Never count.**

**D-1 — capture both prices; fold on write AND sample daily.** `listMinor` (authored) and
`effectiveMinor` (after campaigns) as two OHLC sets on one row, **entry × currency × day only —
no price lists and no per-unit rows.** That dimensionality is a **decision, not an omission**: entries
× currencies × price-lists × units × days is a cardinality nobody asked for, and adding a dimension
later is a migration rather than a silently half-populated column.

Sampler-only was rejected because it loses a price that moves and moves back inside one day
(T55.1b AC4 is that case). The sampler still earns its place by giving a quiet day a row.

Two conditions came with the ruling and are now acceptance criteria:

1. **The fold writes in the same transaction as the price write** (T55.1b AC12). That is the
   invariant M50 established for the effect ledger (#285), and a history row that can be committed
   without its source is the same defect in a new place.
2. **The daily upsert must be safe under concurrent price writes** (T55.1b AC13). Two writers folding
   the same day is the obvious race, and **an OHLC high that loses an update is silent forever.** Test
   it with a real race — an open transaction holding the row — not `Promise.all` over two service
   calls, which serialise on the pool and prove nothing.

**D-2 — `CouponRulebook` + `CouponRulebookVersion` with a pointer swap.** Not the precedent's separate
`CouponDraftRulebook`.

**And the decisive reason is not the one this document first gave.** One model fewer and an atomic
publish are true and are the weaker half of the argument. The real reason is
[#687](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/687), the defect found while
planning this milestone: **the version chain turns the redemption freeze into a foreign key rather
than a snapshot blob, and a snapshot can drift from what it claims to snapshot while a foreign key
cannot.** Quark's separate draft model does not buy that. A future reader weighing "why two models
instead of one" needs the integrity reason, not the ergonomics one.

**D-3 — the audience is authored as a `SavedView` and frozen onto the published version.** And the
reason is a defect finding rather than a design preference: `SavedView.owner` is
`onDelete: Cascade`, so a marketer leaving deletes a live promotion's audience out from under it —
including a view deliberately scoped `ROLE` or `ALL`, whose scope says it belongs to the team while
its foreign key says it belongs to one account. Relayed directly to the M57 lane, whose T57.8 is
saved-view export and inherits the same dependency.

**D-4 — take `isbot`, pinned; do not vendor a pattern file.** The reason is this milestone's own
second finding: **classification is non-backfillable**, because the user-agent is never stored, so a
visit classified wrong today is wrong forever. A vendored pattern list is a guard that **degrades
invisibly** — it keeps passing while the world moves — and permanence is the worst possible property
to pair with silent staleness.

Both required checks were run before the ruling was acted on: `isbot@5.2.2` has **zero dependencies
and zero peer dependencies**, is Unlicense, 48 KB unpacked, ships its own types, and was last
published **2026-08-27**. Pinned exactly. The dual-pass allow-list wrapper stays ours, because that
is the part the specification tests.

**D-5 — `sort=trending` on the existing public list; no new endpoint.** One condition: **it goes
through `src/utils/list-query.ts`**, not a bespoke parameter on that route. M49 shipped the list
contract two days ago precisely so a sort is declared once and consumed by both the schema and the
resolver; a hand-rolled sort on a public list is the first instance of the drift that milestone
exists to prevent. No OpenAPI gate risk — an optional request parameter, or a value added to a
_request_ enum, is not breaking.

**D-6 — a new `watchlist` group.** The ruling sharpened the reason: it is about **consent, not
taxonomy.** Folding price drops into `stock_and_holds` would retroactively change what somebody who
opted into "tell me when it is back" had agreed to receive.

**One requirement decides whether the feature exists at all.** A new group has **no stored preference
for any existing user**, so the default must be declared explicitly and proved:
**a person with a watchlist item who has never opened the preference surface receives the
notification** (T55.5 AC13). That is #671 exactly — membership reminders shipped consent-gated,
members never got them, and it looked like a working feature for months. `marketing: false` is
defensible here only if the default follows it.

**D-7 — the waitlist wins; one message.** Deduplicated **at the recipient**, not per source.

**D-8 — attribute returns to the lines this report counted, and disclose `netAsOf`.** The disclosure
is the part that matters: **a figure that falls every time it is re-run will be screenshotted and
treated as final unless the response says otherwise.**

**D-9 — `sale_period` refuses the purchase and keeps the product published.** Unpublishing would
break links and search results for what is a temporary window. The refusal returns a **reason key the
client localizes**, never a message.

## Task dependency order

```
T55.1a  price-history model + registries
   └─ T55.1b  the capture: fold-on-write + sampler        ← non-backfillable, ships first
        └─ T55.1c  the opening bar (today's price as day 0)
             └─ T55.3   catalog.price_history report
                  └─ T55.5   price-drop alerts (#429)
T55.2a  bot classification at record time                 ← also non-backfillable
   └─ T55.2b  the discontinuity: nullable column + every reader that must say so
        └─ T55.6  trending (#426), which consumes human visits
T55.4a  CouponRulebook + versions + the migration
   └─ T55.4b  redemption reads the frozen version
        └─ T55.4c  draft → publish
             └─ T55.4d  many codes, one rulebook
                  └─ T55.4e  the frozen audience
T55.7   best sellers net of returned units (#666)         ← independent
T55.8   sale_period (#250)                                ← independent
```

**Execution order:** T55.1a → T55.1b → T55.1c → T55.2a → T55.2b → T55.3 → T55.4a → T55.4b → T55.4c →
T55.4d → T55.4e → T55.5 → T55.6 → T55.7 → T55.8.

The two capture halves come first and the reason is arithmetic, not priority: **a price not recorded
today and a visit not classified today are both permanently absent from every chart anyone will ever
draw.** #434 shares #556's property and the brief did not say so — a visit row written now without a
classification cannot be classified later, because the user-agent is deliberately never stored.

## Effort roll-up

| task                                       | effort            | issue |
| ------------------------------------------ | ----------------- | ----- |
| T55.1a / T55.1b / T55.1c                   | S / M / S         | #556  |
| T55.2a / T55.2b                            | M / S             | #434  |
| T55.3                                      | M                 | #556  |
| T55.4a / T55.4b / T55.4c / T55.4d / T55.4e | L / M / M / S / M | #555  |
| T55.5                                      | M                 | #429  |
| T55.6                                      | M                 | #426  |
| T55.7                                      | S                 | #666  |
| T55.8                                      | S                 | #250  |

---

# Tasks

## T55.1a — The price-history model and its five registries `effort:S` · deps: none

**Goal / why:** Give price history somewhere to land before anything writes to it. Nothing charts
yet; this task exists so T55.1b is a service change rather than a service-plus-schema change, and so
the registry work is reviewed on its own rather than buried in the fold.

**Personas:** 🔒 Security · 🗄️ Data · 📊 Product

**Current state:** There is **no** price-history model. `EntryPrice` holds the price a product has
now (`prisma/schema.prisma`, `amountMinor`, `compareAtMinor`, optional `validFrom`/`validTo`), and
`EntryPrice` is **not** in `src/services/history/registry.ts` — verified. When a price changes, the
old value is gone.

**Target state:** `EntryPriceHistory` exists: one bar per `(entryId, currencyCode, day)` with open,
high, low and close for both the authored list price and the campaign-effective price, plus the
observation count. Classified everywhere a new model must be classified. Written by nothing yet.

**Affected files (likely):** `prisma/schema.prisma` (appended block),
`prisma/migrations/20260903200000_m55_entry_price_history/`, `src/services/privacy/personal-data.ts`,
`src/services/authz/scoped-tables.ts`, `src/services/retention/policy.ts`,
`test/integration/organization-leakage-matrix.test.ts`

**Sub-tasks:**

- [ ] Append the model at the end of `schema.prisma` in one block with the milestone in the comment
- [ ] Generate and **read** the migration SQL before committing it
- [ ] `personal-data.ts`: `holds: "none"` with the reason
- [ ] `scoped-tables.ts`: scoped through `Entry`, matching `EntryVisitDaily`'s precedent
- [ ] `retention/policy.ts`: the class, the window and the setting key
- [ ] Run the ten-file model gate block per model, not at the end

**Acceptance Criteria (AC):**

1. Given the model, then a row is unique on `(entryId, currencyCode, day)` and a second write for the
   same triple updates rather than inserts — asserted against the constraint, not against a prior read.
2. Given the model, then it carries `listOpenMinor`, `listHighMinor`, `listLowMinor`,
   `listCloseMinor`, `effectiveOpenMinor`, `effectiveHighMinor`, `effectiveLowMinor`,
   `effectiveCloseMinor`, `samples` and `firstObservedAt`/`lastObservedAt`, all integers in minor
   units of `currencyCode`, and **no** float column anywhere.
3. Given the model, then it has **no** `priceListId` and **no** `productUnitId` column, so the
   dimensions D-1 excluded cannot be half-populated by a later caller.
4. Given `personal-data.test.ts`, then `EntryPriceHistory` is declared `holds: "none"` — a price is a
   fact about the shop — and it therefore appears in **neither** `SECTION_OF` nor
   `DEFERRED_SECTIONS` in `test/integration/export-bundle.test.ts`.
5. Given `scoped-tables.test.ts`, then the model is declared scoped through `Entry` and the test names
   nothing missing.
6. Given `scopingColumns()`, then the model yields no organisation column of its own (it is scoped
   through its parent), so the leakage matrix requires **no** row factory — and that absence is
   recorded in the report as _not coverage_, with `organization-scope-reads.test.ts` named as what
   does cover it.
7. Given `retention-policy.test.ts`, then the model is declared with a reason and a window, and the
   window is expressed in the same `purgeable(...)`/`retained(...)` vocabulary as its neighbours.
8. Given the migration, then it references only tables that exist on `origin/main` at branch time
   (`entries`, `currencies`) and its timestamp is inside `20260903200000`–`20260903209999`.
9. Given a currency with a non-2 minor unit, then nothing in the model assumes cents — asserted by a
   fixture in a 0-decimal currency.
10. Given `Entry` deletion, then the history rows cascade — a price series for an entry that no longer
    exists answers no question and blocks no foreign key.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] The ten-file model gate block run and green, quoted in the report
- [ ] Migration SQL read line by line before commit, and the reading recorded
- [ ] Comment density and naming match `EntryVisitDaily`, the nearest neighbour
- [ ] 🔒 cleared: the model names nobody, holds no identifier, and is readable only behind a report permission
- [ ] No AI trace

**Test notes:** Unit for the registry declarations (they are the fail-closed gates). Integration for
the constraint and the cascade, against the real Postgres.

**Risks / edge cases:** The lane contract's seventh registry only bites for `holds: "personal"`;
AC4 asserts the _absence_ direction, which is the one that catches a lane being tidy. A model with no
foreign key would now be truncated by M53's `resetDatabase()` — this one has two, so it is reached by
`CASCADE` either way, and AC10 is what proves it.

---

## T55.1b — The capture: fold on write, sample on the clock `effort:M` · deps: T55.1a

**Goal / why:** The half that cannot be recovered. Every day this is not running is a day permanently
absent from every price chart the shop will ever draw.

**Personas:** 🗄️ Data · 📊 Product · 🧪 QA

**Current state:** Price writes go through the admin catalogue path and `EntryPrice` rows; campaign
effects are computed at read time by `src/services/catalog/price-resolver.ts` from `Campaign` rows
with `startsAt`/`endsAt`. Nothing observes either. The instance has six repeatable schedulers
(`src/lib/queue/queues.ts`); M43 rode the reminder clock rather than adding a seventh.

**Target state:** Two writers, one bar. A price write folds the new value into today's bar
synchronously with the write's transaction; a daily sampler folds the campaign-effective price for
every priced entry, catching the changes no write causes. Re-running either for the same day
produces the same bar.

**Affected files (likely):** `src/services/catalog/price-history.service.ts` (new),
`src/repositories/catalog/price-history.repository.ts` (new),
`src/services/catalog/price.service.ts`, `src/lib/queue/queues.ts`,
`src/lib/queue/workers/*.worker.ts`, `test/helpers/queue-mocks.ts` (only if a queue is added)

**Sub-tasks:**

- [ ] The fold function: pure, takes an existing bar and an observation, returns the new bar
- [ ] Wire it into every path that writes an `EntryPrice` — grep every caller, not the obvious one
- [ ] The sampler job, riding an existing clock (see AC7)
- [ ] The report/queue registration, if a new job name is needed

**Acceptance Criteria (AC):**

1. Given no bar for `(entry, currency, today)` and a price of 1200, then a bar is created with open,
   high, low and close all 1200 and `samples = 1`.
2. Given a bar with close 1200 and an observation of 900, then high stays 1200, low becomes 900,
   close becomes 900, open is **unchanged**, and `samples` is 2.
3. Given the same observation applied twice, then the bar is identical to applying it once **except**
   `samples` — folding is idempotent in the figures and honest about the count.
4. Given a price that moves 1200 → 900 → 1200 inside one day, then the bar reports open 1200, high
   1200, low 900, close 1200 — the movement is visible in `low` even though open equals close. **This
   is the case a sampler-only design loses, and the test exists to say so.**
5. Given a campaign that starts at 09:00 with no price write, then the day's `effectiveLowMinor`
   reflects the campaign price after the sampler runs, while `listLowMinor` does not move.
6. Given an entry with an authored price in two currencies, then two bars are written and neither is
   converted — a converted price is a display courtesy and is never recorded as a price (D29.3).
7. Given the scheduler, then **no seventh clock is installed**: the sampler runs as a named job on an
   existing repeatable queue, and the choice is recorded with its reason.
8. Given the sampler is run twice for the same day, then the bars are unchanged except `samples` —
   asserted over the specific rows, never over a global `count()`.
9. Given a price write inside a transaction that later rolls back, then **no bar row survives** —
   asserted with the row named, not with a table count, because `entries_search_vector_trg` writes to
   a neighbouring table on the same path.
10. Given an entry with no price at all, then no bar is written — an absent price is not a price of zero.
11. Given the fold, then it never reads the wall clock itself: the day is passed in, resolved from
    `getReportTimeZone()` the way `civilDate` already does, so a shop in Tehran does not get bars cut
    on UTC midnight.
12. Given a price write, then the fold happens **in the same transaction**: if the fold throws, the
    price write fails rather than silently diverging, and there is no path on which a bar is
    committed without its source. (D-1's first condition, and the invariant M50 established for the
    effect ledger in #285. The alternative — a queued fold — loses the exactness that is the whole
    reason for folding on write.)
13. **Given two concurrent price writes folding the same day, then no observation is lost**: the
    resulting bar's `high` is the higher of the two and `samples` is 2. Staged with an **open
    transaction holding the day's row** while the second writer's upsert blocks on it — not
    `Promise.all` over two service calls, which serialise on the connection pool and prove nothing.
    An OHLC high that loses an update is silent forever, which is why this is a named criterion and
    not a note.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** delete the `low` branch of the fold and watch AC4 fail naming `low`; delete the
      idempotency guard and watch AC3 fail; replace the atomic upsert with read-then-write and watch
      AC13 fail on the lost `high`. Committed first, restored with `git checkout --`, `sha256sum`
      verified. Recorded in the commit and the running report.
- [ ] Every caller of the price write path grepped and listed in the report
- [ ] If a queue job name was added: **two** entries in `test/helpers/queue-mocks.ts`
- [ ] 🔒 cleared: the fold reads no request input; the entry and currency come from the row being written
- [ ] No AI trace

**Test notes:** Unit for the fold (pure, fast, every branch). Integration for the wiring and the
rollback case against real Postgres. The rollback case must assert over the specific
`(entry, currency, day)` row.

**Risks / edge cases:** AC9 is where a global count would lie — the four database triggers write rows
no application code touches. AC12 is a genuine trade-off and is stated rather than hidden: folding
inside the transaction makes a history failure a price failure, which is the correct direction for a
record that cannot be recovered, and the wrong direction for uptime. If the owner prefers the other
side, say so and the fold moves to the existing engagement queue.

---

## T55.1c — The opening bar: today's price is the one thing that IS backfillable `effort:S` · deps: T55.1b

**Goal / why:** History cannot be backfilled, but _the present_ can. Without this, every entry's
series starts on the day somebody happens to edit it, so a catalogue whose prices are stable has no
series at all.

**Personas:** 🗄️ Data · 📊 Product

**Current state:** Nothing. After T55.1b, a bar exists only for entries whose price was written or
sampled since deployment.

**Target state:** A one-shot backfill writes an opening bar for every currently priced entry, marked
as derived from the current price rather than observed over the day.

**Affected files (likely):** `prisma/migrations/2026090320100x_m55_price_history_seed/` or a
`scripts/` one-shot — see AC1, this is a decision the task records rather than assumes

**Acceptance Criteria (AC):**

1. Given the backfill, then it is **idempotent**: running it twice leaves the same rows, asserted by
   re-running it in the test.
2. Given an entry priced at 1200 today, then its opening bar has open = high = low = close = 1200 and
   is marked `samples = 1` with `firstObservedAt` set to the backfill instant, **not** backdated —
   a bar claiming to have observed a price before this code existed is a lie in the data.
3. Given an entry with no price, then no bar is created.
4. Given the backfill runs after T55.1b has already written a bar for today, then the existing bar is
   **not** overwritten — a real observation outranks a derived one.
5. Given the backfill, then it is bounded: it processes in batches and does not load the catalogue
   into memory.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests · [ ] idempotency verified by running it twice in the test
- [ ] Whether it ships as a migration or a script is decided **in the task** and the reason recorded
- [ ] No AI trace

**Test notes:** Integration only. AC4 is the interesting one and needs a bar written first.

**Risks / edge cases:** A migration that writes rows is harder to re-run than a script; a script is
easier to forget. AC1 makes either safe.

---

## T55.2a — Bot classification at record time `effort:M` · deps: none

**Goal / why:** View counts are inflated by crawlers and `T44.1a` deduplicates without classifying.
This is the **second** non-backfillable half of the milestone: the user-agent is deliberately never
stored, so a visit recorded today without a classification can never be classified later.

**Personas:** 🔒 Security · 🗄️ Data · 📊 Product

**Current state:** `src/services/content/visit.service.ts` — `VisitSignal` carries
`{ entryId, locale, userId, address }` and **no user-agent**. The worker hashes the address under a
rotating salt and inserts `EntryVisit`. `visit.service.ts`'s own doc comment already says the count
_cannot_ say "whether a reader was a crawler (IDEA-44.9, not in scope)". `EntryVisit` is classified
`holds: "personal"` with `export: "full"`, `erase: "delete"`.

**Target state:** The read path passes the user-agent; the worker classifies it by the IAB dual-pass
method and stores **only the verdict** on `EntryVisit`. The user-agent itself is never persisted.

**Affected files (likely):** `src/services/content/visit.service.ts`,
`src/services/content/bot-classifier.ts` (new), `src/repositories/content/visit.repository.ts`,
`src/controllers/content/content-public.controller.ts`, `prisma/schema.prisma`,
`prisma/migrations/20260903201000_m55_visit_bot_classification/`, `package.json` (`isbot@5.2.2`, pinned exactly — per D-4)

**Acceptance Criteria (AC):**

1. Given a user-agent matching the valid-browser allow-list and no bot pattern, then the visit is
   recorded with `isBot = false`.
2. Given a user-agent matching a known crawler (`Googlebot`, `bingbot`, `GPTBot`, `ClaudeBot`,
   `AhrefsBot`), then `isBot = true` — one case per named agent, so a shrinking pattern set fails
   naming which agent stopped being recognised.
3. **Given a user-agent that matches NOTHING — neither allow-list nor deny-list — then it is
   classified a BOT.** This is the IAB dual-pass rule and it is the single assertion that
   distinguishes this design from a deny-list. It is written as a novel string no list has ever
   seen, and the sabotage for this task is _turning the allow-list into a deny-list_ and confirming
   that this case, and only a handful like it, goes red.
4. Given **no** user-agent header at all, then the visit is classified a bot — a browser sends one.
5. Given a classified visit, then the user-agent string appears in **no** column, no log line and no
   error payload — asserted over the stored row and over captured log output, because a UA is a
   fingerprinting surface and storing it would change `EntryVisit`'s privacy classification.
6. Given the classification, then it happens **in the worker**, not on the request: `enqueueVisit`
   still does one thing, and a read's latency does not move (T44.1a AC1 is not weakened).
7. Given a bot visit, then it is still **recorded** rather than dropped — the row exists with
   `isBot = true`, so the number of crawler reads is knowable rather than merely absent.
8. Given deduplication, then a bot and a human sharing a dedupe key cannot collide into one row in a
   way that changes the human's count — asserted with the specific rows.
9. Given `personal-data.ts`, then `EntryVisit`'s classification is **unchanged** — a boolean verdict
   about software is not more personal than the row already was — and the `because`/`note` is updated
   to say the verdict is stored and the agent is not.
10. Given the classifier, then it is pure and synchronous over a string, with no network call and no
    I/O, so it can be exhaustively tested and cannot fail a visit.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** rewrite the classifier as a deny-list (everything not explicitly denied is human)
      and confirm AC3 and AC4 fail while most other cases pass — then record how many passed, because
      that number is the argument for the design. Restore with `git checkout --` on a committed tree.
- [ ] `isbot` pinned to an exact version; the leaf check re-run at the commit
      (**verified 2026-09-02: `isbot@5.2.2`, zero dependencies, zero peer dependencies, Unlicense,
      48 KB unpacked, own types, last published 2026-08-27**)
- [ ] 🔒 cleared explicitly on AC5 — the user-agent must not reach storage or logs
- [ ] No AI trace

**Test notes:** Unit, exhaustively, over a table of agent strings — real browsers, real crawlers, the
empty string, a novel string, and a string that contains both a browser token and a bot token (a
crawler pretending to be Chrome, which is why the deny-list pass runs second).

**Risks / edge cases:** A crawler that spoofs a full browser UA is undetectable from the UA alone and
this task does not claim otherwise; the report says so rather than implying the count is now clean.
IP-based verification (reverse DNS on Googlebot) is out of scope and filed as an idea.

---

## T55.2b — The discontinuity: a nullable column, and every reader that must say so `effort:S` · deps: T55.2a

**Goal / why:** Filtering crawlers makes every historical figure incomparable with every new one. The
brief is explicit that this must be _handled_, not merely caused.

**Personas:** 📊 Product · 🗄️ Data · 🌐 API

**Current state:** `EntryVisitDaily.visits` is written absolutely by the fold and means "distinct
readers"; `Entry.viewCount` caches the closed-day total. Neither distinguishes a crawler, and every
figure in every chart predates classification.

**Target state:** `visits` keeps its meaning **unchanged** — no historical number moves — and a new
nullable `botVisits` carries the new fact. `null` means _not measured_, which is not `0`.

**Affected files (likely):** `prisma/schema.prisma`, the same migration as T55.2a,
`src/repositories/content/visit.repository.ts`, `src/models/content/content-public.schemas.ts`,
`src/services/reports/definitions/catalog.reports.ts` (if a view report exists), the M44 engagement surfaces

**Acceptance Criteria (AC):**

1. Given a day folded **before** classification shipped, then `botVisits` is `null` and every reader
   renders it as unknown — never as zero. (The precedent is `returns_by_product`'s blank rate: an
   empty denominator is not a rate of nothing.)
2. Given a day folded after, then `botVisits` is an integer and `visits - botVisits` is the human
   figure, computed by the reader rather than stored, so the two can never disagree.
3. Given `visits` on any pre-existing row, then the number is **byte-identical** to what it was before
   this milestone — asserted against a fixture written before the migration.
4. Given any surface that reports a view figure, then it carries `botFilteringSince` (a date or null)
   so a chart that bends has an explanation attached to it rather than beside it.
5. Given `Entry.viewCount`, then its meaning is unchanged (all recorded reads) and this is stated in
   the schema comment — a cached total that silently changed basis is the discontinuity with no flag.
6. Given the fold re-run for a day, then it writes `botVisits` absolutely, never incremented, on the
   same rule `visits` already follows (T44.1b AC1, AC5).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests · [ ] AC3 verified against a pre-migration fixture
- [ ] The discontinuity written into `docs/` where a reader of the chart arrives, not only in the MR —
      a merge-request body stops being read the moment it merges (lane contract)
- [ ] No AI trace

**Test notes:** Integration for the fold and the null-vs-zero distinction; contract test for the
payload field.

**Risks / edge cases:** The temptation is to backfill `botVisits = 0` for old days and have a clean
column. That is the lie AC1 exists to prevent.

---

## T55.3 — `catalog.price_history`, a declared report `effort:M` · deps: T55.1c

**Goal / why:** The surface that reads the capture. A declared report, like every other — not a
bespoke endpoint — so it inherits scope, permission, caching, scheduling, export and the list
contract without re-implementing any of them.

**Personas:** 📊 Product · 🔒 Security · 🌐 API

**Current state:** `src/services/reports/registry.ts` composes six definition files; adding a report
is a definition plus one line. `catalog.reports.ts` already declares `INVENTORY_SCOPE` with
`permission: "inventory.report"` and an `ownerNote` explaining why an `:own` grant is refused.

**Target state:** `catalog.price_history` — a price series per entry per currency over the window,
with both the list and the effective bars, and a payload that says how it was derived.

**Affected files (likely):** `src/services/reports/definitions/catalog.reports.ts`,
`src/repositories/reports/catalog-report.repository.ts`, `src/services/reports/invalidation.ts`

**Acceptance Criteria (AC):**

1. Given the registry, then `catalog.price_history` is registered once, the duplicate-key guard is
   unaffected, and `report-engine.test.ts`'s end-to-end path runs it without a route change.
2. Given a window and an entry, then rows come back one per `(currency, period)` with open, high, low,
   close for both bases, and are **never converted between currencies** — the sales report's own rule.
3. Given a period with no bar, then the row is **absent** rather than zero-filled, and the payload's
   `meta` says the series is sparse and what a gap means (the price did not change and was not
   sampled — not that the product was free).
4. Given a granularity coarser than a day, then the rolled-up bar takes the **first** open and the
   **last** close of the constituent days and the extreme high/low — asserted with a three-day
   fixture whose naive average would differ.
5. Given `meta`, then it carries `samples`, `capturedSince` (the first bar in the instance) and a
   note that data before `capturedSince` does not exist and cannot be recovered.
6. Given a caller holding no report permission, then the report is **absent from the catalogue list
   and refused on a direct run** — the two halves of T43.1b's property, asserted separately.
7. Given an organisation-scoped caller, then rows are narrowed through `Entry`'s organisation and a
   cross-organisation grant is asserted by **checking the premise first** — the parsed scope reads
   `all_orgs` — before asserting what it can see. (`parseGrant` takes `lastIndexOf(":")`, so a grant
   with two suffixes matches nothing and a narrowing test passes vacuously.)
8. Given a report export, then the columns declare their `type: "money"` with a `currencyKey`, so the
   CSV renders minor units correctly rather than as bare integers.
9. Given the invalidation hooks, then a new bar retires the open-period cache for that entry and does
   not retire a closed period.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests · [ ] AC7's premise assertion present and failing when the grant is malformed
- [ ] `test/endpoint/_meta/` run at the end of the task, not only the model gate — the report path
      writes tracked models and several fail-closed checks live only there
- [ ] 🔒 cleared: permission, organisation narrowing, and `:own` refused rather than widened
- [ ] No AI trace

**Test notes:** Report definitions are tested through the engine, not by calling `run` directly.
AC4's fixture is the one that catches a rollup that averages.

**Risks / edge cases:** #673 (M57) may want the same resolved price. **If it does, neither lane
builds a second resolver** — the coordinator sequences it (round brief).

---

## T55.4a — `CouponRulebook` and `CouponRulebookVersion`, and the migration that gives every coupon one `effort:L` · deps: none

**Goal / why:** The largest task in the milestone, and its risk is the migration rather than the
feature. Every existing coupon must come out of it with a rulebook, and no placed order may change.
It is also half the fix for [#687](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/687):
the version rows are what a redemption can point **at**, which is what turns the freeze into a
foreign key instead of a blob.

**Personas:** 🔒 Security · 🗄️ Data · 💰 Finance · 📊 Product

**Current state:** `Coupon { organizationId, id, code @unique, description, isActive, rules Json,
timesUsed }`. The rules are inline, so fifty influencer codes are fifty copies and a running
promotion cannot be edited safely. `src/services/coupon/registry.ts` validates the rule array against
registered handlers; `src/services/coupon/engine.ts` is pure and synchronous over an injected context.

**Target state (per D-2):** `CouponRulebook` holds a name, the editable `draftRules`, and
`publishedVersionId`. `CouponRulebookVersion` holds an immutable `(rulebookId, version, rules,
audienceQuery, publishedAt, publishedByUserId)`. `Coupon` gains `rulebookId`; `Coupon.rules` is
retained for one release as the fallback and is read by nothing.

**Affected files (likely):** `prisma/schema.prisma`,
`prisma/migrations/20260903202000_m55_coupon_rulebooks/`, `src/services/privacy/personal-data.ts`,
`src/services/authz/scoped-tables.ts`, `src/services/retention/policy.ts`,
`src/services/authz/catalog.ts`, `src/repositories/coupon/coupon.repository.ts`,
`test/integration/organization-leakage-matrix.test.ts`

**Sub-tasks:**

- [ ] The two models, appended in one block
- [ ] The data migration: one rulebook + one version per existing coupon, rules copied verbatim
- [ ] The registries (both models are organisation-scoped — `Coupon` carries `organizationId`)
- [ ] `catalog.ts`: `coupons.publish` as its own resource (see AC8)

**Acceptance Criteria (AC):**

1. Given the migration on a database with N coupons, then exactly N rulebooks and N versions exist
   afterwards, each version's `rules` **byte-identical** to the coupon's `rules` — asserted by
   comparing the JSON, not by counting rows.
2. Given a coupon whose `rules` is `[]`, then it still gets a rulebook and a version — an empty
   rulebook is a valid promotion (a bare percentage-off code has gates but no scope), and skipping it
   would leave a coupon with no rulebook that every later code path must special-case.
3. Given the migration, then it is **reversible in principle and stated so**: `Coupon.rules` is not
   dropped in this migration, so a rollback loses nothing.
4. Given the migration, then every coupon's `rulebookId` is non-null afterwards and the column is made
   `NOT NULL` **in the same migration**, after the backfill — a nullable foreign key that everything
   assumes is populated is a null-check in every reader forever.
5. Given a rulebook, then it carries the **same** `organizationId` as the coupons that reference it,
   and a coupon may not reference a rulebook from another organisation — enforced, and asserted
   with a cross-organisation attempt.
6. Given `organization-leakage-matrix.test.ts`, then **both** models have a row factory, because both
   carry their own `organizationId` and `scopingColumns()` yields them. (This is the registry that
   has caught three lanes.)
7. Given `personal-data.ts`, then both are `holds: "none"` — a promotion's rules are the shop's, not a
   person's — **including** the frozen audience query, which names a _segment_ and not a member of
   one. If T55.4e's audience turns out to be able to name an individual, this classification changes
   and the export-bundle obligation applies; the task must check rather than assume.
8. Given `catalog.ts`, then **`coupons.publish`** exists as its own resource on the `coupons.release`
   precedent, with the comment saying why it is not `coupons.edit`: editing a draft changes nothing
   anybody can redeem, and publishing changes what every code backed by the rulebook is worth.
9. Given the new permission, then a test **builds an operator who actually holds it** and passes the
   gate — never a test asserting the string is present in a catalog. A fine-grained permission no
   role's capability expands to is a gate nobody can pass.
10. Given a version row, then it is immutable: an update to `rules` on a published version is refused
    at the repository, and the refusal names the version.
11. Given `retention/policy.ts`, then versions are `retained` with the reason — they are what makes an
    old order explainable, and deleting them would break the freeze.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** remove the organisation check in AC5 and watch the cross-organisation test fail
      naming the organisation; remove the `NOT NULL` from AC4 and watch the migration test fail
- [ ] Migration SQL read line by line; the backfill run against a copy of a realistic coupon set
- [ ] Ten-file model gate block run per model
- [ ] 🔒 cleared: organisation isolation, permission separation, version immutability
- [ ] No AI trace

**Test notes:** The migration is tested by building a probe database from the migrations alone —
`migrate diff --from-config-datasource` diffs the _live_ database and cannot see what is already
applied there.

**Risks / edge cases:** This is the task that can break money. AC1's byte-identity assertion is the
one that matters; a rules array that survives the migration _nearly_ intact is a discount that
changes silently.

---

## T55.4b — Redemption reads the version frozen at redemption time `effort:M` · deps: T55.4a

**Goal / why:** [#687](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/687). The
invariant M29's rules-snapshot established and #10's capstone asserts **does not hold for coupon
rules** — `OrderCoupon` stores only `couponId`, and the order snapshot stores only
`couponCodes: string[]`. The money is frozen; the rules that produced it are not, and editing a live
coupon silently rewrites the reasoning behind every order it ever discounted. **This task
establishes the invariant rather than preserving it**, and it is the half of #555 that survives if
the milestone is ever cut back.

**Personas:** 🔒 Security · 💰 Finance · 🗄️ Data

**Current state:** `src/services/order/order-rules-snapshot.ts` freezes currency, tax, pricing,
workflow version, shipping decision, discretionary pricing and `couponCodes: string[]`.
`OrderCoupon`'s comment says it is deliberately not a foreign key to `coupons`, so that deleting a
coupon does not take a draft's line with it.

**Target state:** `CartCoupon` and `OrderCoupon` each record the `rulebookVersionId` in force when the
code was applied. Evaluation reads that version. A publish after the fact reaches nothing.

**Affected files (likely):** `prisma/schema.prisma`, the T55.4a migration,
`src/services/coupon/coupon-cart.service.ts`, `src/services/order/order-rules-snapshot.ts`,
`src/services/checkout/order-money.ts`, `src/services/coupon/coupon-release.service.ts`

**Acceptance Criteria (AC):**

1. Given a code applied to a cart, then `CartCoupon.rulebookVersionId` records the published version
   at that instant.
2. Given a rulebook published again after the code was applied, then re-evaluating that cart uses the
   **recorded** version and the discount does not move — asserted on the money, not on a flag.
3. Given an order placed under version 1 and a publish to version 2, then reprinting the order,
   refunding it, and releasing the coupon all read version 1.
4. Given the order rules snapshot, then it carries the version ids alongside `couponCodes`. The
   snapshot `version` is **not** bumped, because the field is additive and
   `ORDER_RULES_SNAPSHOT_VERSION`'s contract is that an unknown version falls back to stored totals —
   adding a field a v1 reader ignores does not need a new version, and the reason is recorded beside
   the field.
5. Given an order placed **before** this milestone, then it has no recorded version, and every reader
   falls back to the coupon's current rulebook **and says so** — a figure derived from a fallback is
   labelled, never presented as frozen.
6. Given `rulebookVersionId` on `OrderCoupon`, then it follows the existing rule on that model: it is
   deliberately **not** a cascading foreign key that could take an order's line with it, and the
   comment says so beside the column.
7. Given a coupon release (`coupon-release.service.ts`), then it reads the frozen version — and
   `captureChange` is called for every tracked field it writes, because M50 found that path writing
   three tracked fields with no history row.
8. Given a cart whose recorded version has been deleted (it cannot be, per T55.4a AC10, but the
   reader must not assume), then the code is treated as one that stopped applying — the same
   behaviour the evaluation already gives a code it cannot find.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** make evaluation read the rulebook's _current_ published version instead of the
      recorded one, and watch AC2 and AC3 fail naming the discount that moved. **Assert which rule
      refused / which figure moved**, not merely that something did.
- [ ] `test/endpoint/_meta/` run at the end of this task — it writes tracked models
- [ ] 🔒 cleared: a placed order cannot be changed by an act performed after it was placed
- [ ] No AI trace

**Test notes:** The money assertion is the load-bearing one. A test asserting "the version id is
recorded" passes against an implementation that records it and ignores it.

**Risks / edge cases:** AC5 is the honest half — a shop with existing orders has orders this cannot
retroactively freeze, and pretending otherwise would be worse than labelling it.

---

## T55.4c — Draft, preview, publish — atomically `effort:M` · deps: T55.4b

**Goal / why:** The thing a marketer cannot do today: change a running promotion without ending it
and breaking every link already shared.

**Personas:** 🎨 Admin experience · 🔒 Security · 📊 Product

**Current state:** Editing a coupon's `rules` changes them for everyone immediately, with no preview
and no way back. `src/services/coupon/coupon-admin.service.ts` validates through
`validateCouponRules` and writes.

**Target state:** `draftRules` is edited freely and read by nothing that redeems. Publishing writes a
version and swaps the pointer in one transaction. A preview evaluates the draft against a sample
cart without touching anything.

**Affected files (likely):** `src/services/coupon/rulebook-admin.service.ts` (new),
`src/routes/admin/coupon-rulebooks.routes.ts` (new), `src/controllers/coupon/*`,
`src/models/coupon/*.schemas.ts`, `src/i18n/messages/{en,fa}/coupon.ts`,
`scripts/endpoint-inventory/bundle-map.ts` (**bundle `T30.140`**)

**Acceptance Criteria (AC):**

1. Given a draft edit, then no live redemption changes — asserted by evaluating a cart before and
   after the edit and comparing the money.
2. Given a publish, then a version row and the pointer swap happen in **one** transaction: if the
   version insert fails, the pointer does not move, asserted with the specific rows.
3. Given two concurrent publishes of the same rulebook, then exactly one wins and the loser is
   refused naming the version it lost to — **staged with an open transaction holding the row**, not
   with two `app.inject` calls, which serialise and prove nothing (lane contract §4, seventh shape).
4. Given a publish, then the version number increments by exactly one and a gap is impossible —
   enforced by a unique index on `(rulebookId, version)`, and the guard tested by the
   open-transaction recipe rather than by two concurrent requests.
5. Given a draft with an unknown rule type, then **publish is refused** and the draft is still
   saved — a draft is allowed to be invalid, a published version is not.
6. Given the preview, then it evaluates the **draft** against a caller-supplied sample cart and writes
   nothing at all — asserted with a `sum(xmin)` + `count(*)` snapshot over the coupon tables.
7. Given a caller holding `coupons.update` but not `coupons.publish`, then the draft edit succeeds and
   the publish is 403 — the separation is the point.
8. Given the endpoints, then they carry a rate-limit tier and appear in the generated inventory and
   bundle map; the bundle is appended as **phase 3** with id `T30.140`.
9. Given every user-facing string, then it exists in **both** `en` and `fa`, in this milestone's own
   catalogue file where possible, and uses the `{param}` placeholder dialect the current guard pins.
10. Given a publish, then it is recorded in the audit log with the rulebook, the version and the actor.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** replace the transaction with two statements and watch AC2 fail; remove the unique
      index and watch AC4's staged-concurrency test fail with `P2002` absent
- [ ] `npm run gen:inventory && npm run gen:bundles` run and committed **with** the change
- [ ] `test/endpoint/_meta/` green, including the rate-limit tier declaration
- [ ] 🔒 cleared: publish is its own permission; preview writes nothing; organisation isolation holds
- [ ] No AI trace

**Test notes:** AC3 and AC4 use the open-transaction recipe verbatim from the lane contract: an
uncommitted insert, the guard's own insert blocking on the index, the holder committing, the blocked
insert failing `P2002`, and catching that violation being what makes it a duplicate.

**Risks / edge cases:** AC6's snapshot is the fallback instrument; prefer asserting over the specific
rows the preview would have touched.

---

## T55.4d — Many codes, one rulebook `effort:S` · deps: T55.4c

**Goal / why:** Fifty influencer codes with identical terms, and a correction that is one edit.

**Personas:** 📊 Product · 🎨 Admin experience

**Current state:** `Coupon.code` is `@unique` and the rules live on the coupon.

**Target state:** Several coupons reference one rulebook. Creating codes in bulk is one call.

**Affected files (likely):** `src/services/coupon/rulebook-admin.service.ts`,
`src/services/admin-bulk/coupons.bulk.ts`, `src/models/coupon/coupon.schemas.ts`

**Acceptance Criteria (AC):**

1. Given three coupons on one rulebook, then all three evaluate to the same discount on the same cart.
2. Given a publish, then all three change together — and any cart that already applied one keeps its
   frozen version (T55.4b AC2 asserted through this path too).
3. Given bulk creation of N codes, then it is one transaction and a duplicate code anywhere in the
   batch fails the whole batch naming the offending code and its index.
4. Given a usage limit rule on the rulebook, then the count it gates on is stated: **per code** or
   **across the rulebook** — one of the two, decided in the task, declared in the rule's config, and
   tested both ways. A campaign-wide cap and a per-code cap are different products and an
   unspecified one is a bug in waiting.
5. Given a coupon deleted, then its rulebook survives if another coupon references it.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests · [ ] AC4's choice recorded as a numbered decision in the report
- [ ] No AI trace

**Test notes:** AC4 is the one that needs both directions written, because the existing
`USAGE_LIMIT` rule counts redemptions per coupon and the rulebook makes "per campaign" newly
expressible.

**Risks / edge cases:** `timesUsed` currently lives on `Coupon`. If AC4 chooses campaign-wide, the
counter's home moves and that is a data migration, not a read change.

---

## T55.4e — The audience, authored as a `SavedView` and frozen on publish `effort:M` · deps: T55.4d

**Goal / why:** "Customers in the wholesale group who bought in the last 90 days", expressed once and
reused — without adding a second saved-query mechanism, and without a live promotion that a departing
colleague can delete.

**Personas:** 🔒 Security · 📊 Product · 🗄️ Data

**Current state:** `SavedView { ownerId (Cascade), resource, name, query Json, scope PRIVATE|ROLE|ALL }`
already stores named, reusable query definitions over an admin resource. The coupon engine is pure and
takes injected data. `src/utils/list-query.ts` builds the predicates — and carries a known defect the
lane contract names: a comment claiming clauses are _"ANDed by virtue of being in one object"_ when
two spreads writing one key means the later wins.

**Target state (per D-3):** An `AUDIENCE` gate rule whose config names the frozen query on the
version. Authoring picks a `SavedView`; publishing copies its resolved query onto the version.

**Affected files (likely):** `src/services/coupon/rules/gates.ts`,
`src/services/coupon/coupon-cart.service.ts`, `src/services/coupon/rulebook-admin.service.ts`,
`src/repositories/user/user.repository.ts`

**Acceptance Criteria (AC):**

1. Given a customer inside the audience, then the coupon is eligible; outside, it is ineligible with a
   reason key naming the audience rather than saying "ineligible".
2. Given the published version, then the audience query is **copied onto it**, and deleting the
   `SavedView` afterwards changes nothing — asserted by deleting it and re-evaluating.
3. Given a guest (no account), then an audience-gated coupon is ineligible rather than erroring — the
   engine's `customer` is `null` by design.
4. **Given the membership test, then the identity predicate is asserted to have SURVIVED into the
   executed query** — the premise, before the behaviour. A query built by spreading a caller-supplied
   filter over an `id` predicate can silently lose the `id`, and the failure mode is _an audience that
   matches everybody_, which looks exactly like a working coupon.
5. Given an audience query naming a field the resource does not expose, then publish is refused — the
   same rule as an unknown coupon rule type.
6. Given the evaluation, then it is **one indexed query per cart evaluation**, not one per line, and
   the engine stays pure: the service resolves membership and injects a boolean.
7. Given a `SavedView` scoped `PRIVATE`, then it may still be used for authoring (the author owns it)
   but the _published_ version no longer depends on it — so no scope change to `SavedView` is needed
   and none is made.
8. Given an audience, then it may narrow but never widen: an audience-gated coupon is never eligible
   for somebody the other gates already refused.
9. Given the frozen query, then it names a segment and not an individual — checked, and if it can name
   an individual, `personal-data.ts` for `CouponRulebookVersion` changes and the export-bundle
   obligation applies (T55.4a AC7).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** drop the `id` predicate from the membership query and watch AC4 fail on the
      premise — not on the behaviour, which would still look correct
- [ ] AC9 checked against the actual query vocabulary, and the answer recorded either way
- [ ] 🔒 cleared: no request input reaches the audience query; the group is resolved server-side from
      the user id, on the existing `loadCustomer` rule
- [ ] No AI trace

**Test notes:** AC4 is the specification. Write it first.

**Risks / edge cases:** If the `list-query.ts` defect is still live, this task **finds** it rather than
works around it: open a `type::bug` issue, link it, and decide by the standing rule — this touches
shared logic, so it gets the issue and a linked test rather than a fix riding in this MR.

---

## T55.5 — Price-drop and back-in-stock alerts from a favourite `effort:M` · deps: T55.1c, T55.2a (independent), D-6, D-7

**Goal / why:** The wishlist is the clearest demand signal a catalogue produces, and until now it
produced nothing. The owner has already ruled these **transactional**.

**Personas:** 🔒 Security · 🌍 i18n · 📊 Product · 🔔 Notifications

**Current state:** `UserRelation { userId, targetType, targetId, type }` with `favourite` in a closed
vocabulary — that is the list. `StockWaitlistEntry` is a separate, per-unit, rationed promise with
`inventory.back_in_stock` (`group: "stock_and_holds"`, `transactional: true`) already shipped.
Nothing watches a favourite. `NOTIFICATION_GROUPS` is closed and `registry.test.ts` pins the event
count at **103**.

**Target state:** Two events, in the group D-6 settles, both `transactional: true`. A price drop is
detected from the price bar T55.1b writes; a restock from the availability transition the waitlist
already observes. Turning them off is done from the list, or from the group's preference switch.

**Affected files (likely):** `src/services/notifications/events/groups.ts` (per D-6),
`src/services/notifications/events/catalog.events.ts` (new — a new file, not an edit to a shared one),
`src/services/notifications/events/registry.ts`, `src/services/catalog/price-history.service.ts`,
`src/services/inventory/waitlist.ts`, `src/i18n/messages/{en,fa}/`

**Acceptance Criteria (AC):**

1. Given both events, then each declares `transactional: true` and a group whose `marketing` is
   `false`, and `groups.test.ts` passes — **the flag and the group must agree or the test names the
   event.** This is the #671 defect and it is not to be reproduced.
2. Given a person who has **not** consented to marketing, then they receive both alerts — asserted
   through `consent.ts`, because that is the exact path #671 failed on.
3. Given a favourited entry whose bar closes below the previous bar's close, then every favouriter is
   notified **once**, with the old and new price and the currency — idempotent across a re-run of the
   detection, enforced by a derived job id rather than a prior read.
4. Given a price that drops and recovers inside one day, then **no** alert fires: the comparison is
   close-to-close between periods, not observation-to-observation. (Stated because the intraday
   movement is visible in the bar and would otherwise be tempting.)
5. Given a price rise, then nothing is sent.
6. Given a person who holds a **live waitlist entry** on any unit of the entry, then the favourite
   restock alert is **suppressed** and they get the waitlist message only — one person, two lists,
   exactly one message (D-7).
7. Given the recipient's locale, then the message is rendered in the locale resolved for that person
   at send time, and **asserted on the rendered bytes**, not on the code path — a locale plugin that
   negotiates on `onSend` leaves `request.localeCode` undefined in a handler, and the symptom is a
   correct-looking English fallback.
8. Given an erased account, then no alert is sent to it and the favourite is already gone
   (`UserRelation` is `erase: "delete"`).
9. Given a favourite pointing at a non-product entry, then no price alert is possible and none is
   attempted — `targetType` is a closed vocabulary and the detection filters on it.
10. Given the event registry, then the pinned count moves from **103** to **105** and both values are
    reported. If D-6 adds a group, every count pinned over `NOTIFICATION_GROUPS` moves too and is
    reported with both values.
11. Given a bulk drop across many entries, then the fan-out is bounded and enqueued, never sent inline
    — a price edit must not become an N-recipient send on the request path.
12. Given the alert, then it carries no more than the entry, the prices and an unsubscribe route —
    `inboxData` is declared explicitly rather than left to the provider's guess.
13. **Given a person who holds a watchlist item and has NEVER opened the preference surface, then
    they receive the notification.** A new group has no stored preference for any existing user, so
    the default decides whether the feature exists at all — and this is #671's shape exactly:
    membership reminders shipped gated, the members who needed them never got them, and it looked
    like a working feature for months. Asserted over a person with **no** `NotificationPreference`
    row, not over a person who opted in.
14. Given the group, then it appears on the preference surface as suppressible and switched ON by
    default, and the stored-row absence is never mistaken for a stored `false`.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** flip one event to `transactional: false` and watch AC1 fail naming the event, and
      AC2 fail on a recipient who never consented; then flip the group's default to off and watch
      AC13 fail on the person who never opened preferences. Both halves of #671 in one task.
- [ ] Both pinned counts reported with old and new values, **and the coordinator told** — a group
      added to a closed vocabulary is a rule that constrains other lanes (lane contract §1)
- [ ] 🌍 both `en` and `fa`, in this milestone's own catalogue file
- [ ] No AI trace

**Test notes:** AC2 is the load-bearing one and must go through `consent.ts` rather than asserting the
flag. AC6 needs one person on both lists.

**Risks / edge cases:** AC3's idempotency is the classic double-send. Derive the job id from
`(event, entryId, day, userId)` so a re-run collapses, and assert it — a re-send is the failure a
recipient notices.

---

## T55.6 — Trending: views over a rolling window `effort:M` · deps: T55.2b, D-5

**Goal / why:** "Popular now" is meaningless over all time. The issue is small; its risk is the one
the brief names — recomputing per request over a view table looks fine in development and falls over
on the day it matters.

**Personas:** 📊 Product · 🌐 API · 🧪 QA

**Current state:** `EntryVisitDaily` holds the per-entry, per-locale daily series and is folded by the
existing content-engagement sweep. `Entry.viewCount` caches the closed-day total. The public list
(`publicListQuerySchema`) has **no `sort` parameter at all**.

**Target state (per D-5):** A materialised trending score per entry per locale per window, refreshed
by the sweep that already runs, and `sort=trending` on the existing public list.

**Affected files (likely):** `prisma/schema.prisma` (an `EntryTrending` table or columns —
decided in the task), `prisma/migrations/20260903204000_m55_entry_trending/`,
`src/lib/queue/workers/content-engagement.worker.ts`,
`src/repositories/content/visit.repository.ts`,
`src/models/content/content-public.schemas.ts`, `src/controllers/content/content-public.controller.ts`

**Acceptance Criteria (AC):**

1. Given `sort=trending`, then entries are ordered by the window score descending, with a stable
   tiebreak (`publishedAt`, then `id`) so two equal scores do not reorder between pages.
2. Given `sort=trending`, then it composes with `terms`, `filter`, `locale` and pagination — "popular
   now in handbags" is the question, and a listing that only sorts the whole type does not answer it.
3. Given the score, then it is read from a **materialised** row, and serving one page costs **no**
   aggregation over `entry_visit_daily` — asserted by counting queries, not by timing.
4. Given the sweep has not run since the last fold, then the score is **stale by a bounded amount**
   that the payload states, rather than silently fresh-looking. A hopping window trades staleness for
   cost; the trade is declared.
5. Given classification is live (T55.2b), then the score uses **human** visits; for days where
   `botVisits` is `null`, it uses total visits and the payload says the series is mixed.
6. Given an entry with no visits in the window, then it has no trending row and is absent from a
   trending sort rather than ranked last with zero — the same sparse rule as T55.3 AC3.
7. Given the window, then its length is a setting with a declared default and is **not** a caller
   parameter that could ask for an arbitrary window and force an aggregation. If a second window is
   wanted, it is a second materialised column.
8. Given `sort` is a new optional request parameter with a closed enum, then the OpenAPI
   breaking-change gate passes — adding a value to a **request** enum is permitted; the task confirms
   this against the gate rather than assuming it.
9. Given an unknown `sort` value, then it is refused naming the accepted values, never silently
   ignored.
10. Given the sweep, then it writes the score **absolutely**, never incremented, so a re-run produces
    the same number (the rule `EntryVisitDaily` already follows).
11. **Given the sort, then it is declared through `src/utils/list-query.ts`** and consumed from that
    one declaration by both the request schema and the resolver — never as a bespoke parameter read
    off the route. D-5's condition: M49 shipped the list contract two days ago so that a sort is
    declared once, and a hand-rolled sort on a public list is the first instance of the drift that
    milestone exists to prevent. Asserted by the schema's accepted values being **derived from** the
    declaration rather than restated beside it.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** make the score compute per request and watch AC3 fail on the query count
- [ ] `npm run gen:inventory && npm run gen:bundles` if the endpoint's surface changed
- [ ] The staleness bound written where a reader of the listing arrives
- [ ] No AI trace

**Test notes:** AC3 is the specification of the whole task — write it first and let it drive the shape.

**Risks / edge cases:** Exponential decay is the recommended refinement in the literature and is
deliberately **not** here — it is one arithmetic change to a materialised score and is filed as an
idea rather than smuggled in.

---

## T55.7 — Best sellers, net of returned units `effort:S` · deps: none (D-8)

**Goal / why:** `commerce.best_sellers` says `basis: "gross"` the moment a window holds a refund, with
a `basisNote` waiting on something that shipped in round 2. A note that outlives its condition is
worse than no note.

**Personas:** 📊 Product · 💰 Finance · 🧪 QA

**Current state:** Verified in `src/services/reports/definitions/commerce.reports.ts:106-157`:
`windowHasRefunds()` returns a count, `basis = refunded === 0 ? "net_of_returns" : "gross"`, and the
note says per-product attribution _"needs M40's claims"_. Those claims exist:
`loadReturnsByProduct` in `src/repositories/reports/returns-report.repository.ts:201` already
computes `units_accepted` per `product_entry_id` from `claim_items`.

**Target state:** Units net of accepted returned units, on the cohort D-8 settles, with `basis` naming
what was actually computed and **no** per-product value figure.

**Affected files (likely):** `src/repositories/reports/commerce-report.repository.ts`,
`src/services/reports/definitions/commerce.reports.ts`

**Acceptance Criteria (AC):**

1. Given a window with returns, then `units` is net of accepted returned units and `basis` is
   `net_of_returned_units` — a name that says exactly what it is, not `net_of_returns`, which would
   imply value.
2. Given the ranking measure `units`, then the ranking is over the **net** figure; the gross figure is
   also returned so the two are comparable.
3. Given a returned unit, then it is attributed to the order line it was sold on (D-8 cohort (b)), so
   a return of a two-year-old order does not suppress a product that sold well this month.
4. Given a claim raised but **not accepted**, then nothing is subtracted — `outcome = 'ACCEPTED'` is
   the filter, matching `returns_by_product`'s own definition.
5. Given the payload, then `basisNote` no longer names anything as pending, and **carries
   `netAsOf`** with a statement that a past window's net figure keeps falling as late returns arrive.
6. Given a per-product **value** figure, then it does not ship. A test asserts the absence of any
   money column derived from claim credit, and the note explains why —
   `ClaimItem.lineGrossMinor` is the claim's _request_ value and T43.2e AC2 rules it out.
7. Given T43.2a's existing tests, then each changed expectation is changed **deliberately with the
   reason recorded in the commit** — never adjusted until a new number passes.
8. Given a window with no returns at all, then the figures are identical to today's, asserted against
   the existing fixture, so a shop with no returns sees no change.
9. Given net units of zero (everything sold came back), then the product is still listed with zero,
   not dropped — a product whose entire run was returned is exactly the row an operator needs to see.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** remove the `ACCEPTED` filter and watch AC4 fail on the specific figure
- [ ] Every changed expectation in T43.2a's suite listed in the report with its reason
- [ ] No AI trace

**Test notes:** The fixture needs a sale in the window, a claim accepted **after** it, and a claim
rejected — three rows that separate every branch.

**Risks / edge cases:** This changes numbers an operator may already be using. AC8 is what proves it
changes nothing where nothing came back.

---

## T55.8 — `sale_period`: a unit available only in a date window `effort:S` · deps: none (D-9)

**Goal / why:** The precedent's `sale_period` — seasonal availability without unpublishing the
product. The smallest task here and the one most likely to be cut; it is last for that reason.

**Personas:** 📊 Product · 🌐 API · 🎨 Admin experience

**Current state:** `ProductUnit.availability` is `in_stock | reserved | sold` (a database check
constraint, `src/services/inventory/constants.ts`). The cart gate is
`src/services/cart/cart.service.ts:61` and `src/services/cart/cart-lines.ts:125`. `PriceList` and
`EntryPrice` already carry `validFrom`/`validTo`, so a date window is an established shape here.

**Target state:** `ProductUnit.saleFrom` / `saleTo`, both nullable and open-ended by default. Outside
the window the unit cannot be added to a cart or reserved; the product stays published and visible.

**Affected files (likely):** `prisma/schema.prisma`,
`prisma/migrations/20260903205000_m55_product_unit_sale_period/`,
`src/services/cart/cart.service.ts`, `src/services/cart/cart-lines.ts`,
`src/services/inventory/units.ts`, `src/models/content/content-public.schemas.ts`,
`src/i18n/messages/{en,fa}/`

**Acceptance Criteria (AC):**

1. Given `saleFrom` in the future, then adding the unit to a cart is refused with a reason key naming
   the **date**, not merely "unavailable".
2. Given `saleTo` in the past, then the same, with its own reason key — **two rules that refuse the
   same input for different reasons must be distinguishable**, so the tests assert which key refused.
3. Given both null, then behaviour is **byte-identical** to today, asserted against the existing cart
   fixtures — every existing unit means "always on sale".
4. Given the window is open, then nothing changes.
5. Given the entry, then it stays **published and listed** while out of window — that is the whole
   point — and the public payload says the unit is out of its sale window and when it opens.
6. Given a line already in a cart when the window closes, then the behaviour is decided in the task
   and tested: the line is marked unavailable at checkout rather than silently priced. (`cart-lines.ts`
   already has a precedent for a line that stopped applying.)
7. Given an admin write with `saleFrom >= saleTo`, then it is refused naming both fields.
8. Given the times, then they are compared in the instance's report time zone, on the same rule
   T55.1b AC11 follows — a season that ends "on the 31st" does not end at UTC midnight.
9. Given a reservation attempt outside the window, then it is refused on the same rule as the cart —
   one guard, two callers, not two guards.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] **Sabotage:** delete the `saleTo` branch and watch AC2 fail on **its own key**, not on AC1's —
      a closed unit may already be refused for another reason, and a boolean assertion cannot tell
      them apart (lane contract, fifth shape)
- [ ] 🌍 both `en` and `fa`
- [ ] No AI trace

**Test notes:** AC3 is the regression guard for the whole task.

**Risks / edge cases:** AC6 is the only genuinely open behaviour; it is decided in the task rather than
here because the cart's existing handling of a line that stopped applying is the answer and should be
matched rather than invented.

---

# The shared-file ledger

Everything this milestone must write outside its own files, with the allocation it uses. **This table
is what the running report keeps current, and it is what the coordinator is told about.**

| file                                                                       | what M55 writes                                                                                                                                                                                                                                                                 | task                          |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `prisma/schema.prisma`                                                     | `EntryPriceHistory`, `CouponRulebook`, `CouponRulebookVersion`, `EntryTrending`; columns on `EntryVisit`, `EntryVisitDaily`, `Coupon`, `CartCoupon`, `OrderCoupon`, `ProductUnit` — appended in one block                                                                       | all                           |
| `prisma/migrations/`                                                       | `20260903200000`, `…201000`, `…202000`, `…204000`, `…205000`                                                                                                                                                                                                                    | all                           |
| `src/services/privacy/personal-data.ts`                                    | 4 new models, `EntryVisit`'s note amended                                                                                                                                                                                                                                       | T55.1a, T55.2a, T55.4a, T55.6 |
| `src/services/authz/scoped-tables.ts`                                      | 4 new models                                                                                                                                                                                                                                                                    | same                          |
| `src/services/retention/policy.ts`                                         | 4 new models — **append inside our own block; M56 reads the whole registry and must not reshape it while we add to it** (round brief)                                                                                                                                           | same                          |
| `test/integration/organization-leakage-matrix.test.ts`                     | row factories for `CouponRulebook` and `CouponRulebookVersion` only                                                                                                                                                                                                             | T55.4a                        |
| `test/integration/export-bundle.test.ts`                                   | **nothing** — every new model is `holds: "none"`, so it must appear in neither `SECTION_OF` nor `DEFERRED_SECTIONS`. The absence is asserted (T55.1a AC4).                                                                                                                      | —                             |
| `src/services/authz/catalog.ts`                                            | `coupons.publish`                                                                                                                                                                                                                                                               | T55.4c                        |
| `src/services/notifications/events/groups.ts`                              | one group, per D-6 — **a closed vocabulary; announced to the coordinator when written**                                                                                                                                                                                         | T55.5                         |
| `src/services/notifications/events/registry.ts`                            | one import + one spread; `catalog.events.ts` is a **new file**                                                                                                                                                                                                                  | T55.5                         |
| `src/i18n/messages/{en,fa}/`                                               | this milestone's own catalogue file, plus one import and one array entry per `index.ts`                                                                                                                                                                                         | T55.4c, T55.5, T55.8          |
| `scripts/endpoint-inventory/bundle-map.ts`                                 | **`T30.140`** (rulebooks), appended as phase 3. D-5 keeps trending on the existing list, so `T30.141`–`T30.144` are expected to go unused and owe an entry each in `SKIPPED_BY_BLOCK_ALLOCATION` (`test/unit/endpoint-bundles.test.ts`), **written last** — see the note below. | T55.4c                        |
| `src/routes/admin/index.ts`, `src/plugins/swagger.plugin.ts`               | one import + one registration each                                                                                                                                                                                                                                              | T55.4c                        |
| `src/config/rate-limit-tiers.ts`                                           | **expected: nothing.** No endpoint here spends money or a provider quota — the alerts are sent by a background job, not by a request. If that changes, `METERED_ENDPOINTS` moves from **19** and both values are reported.                                                      | —                             |
| `src/lib/queue/queue-names.ts`, `worker.ts`, `test/helpers/queue-mocks.ts` | **expected: nothing** — T55.1b rides an existing clock and T55.6 rides the existing sweep. If a queue is added, **two** entries in `queue-mocks.ts`.                                                                                                                            | —                             |
| `src/services/history/registry.ts`                                         | **nothing.** The version chain is the audit trail (D-2); adding a second one would be the "second answer to one question" this project refuses.                                                                                                                                 | —                             |

## Pinned counts this milestone is expected to move

| pin                 | file                                                                   | from    | to      | why                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------- | ------- | ------- | ------------------------------------------------------------------------------------------------------------------- |
| notification events | `src/services/notifications/events/registry.test.ts:141`               | **103** | **105** | two events in T55.5                                                                                                 |
| notification groups | none — `groups.test.ts:82` asserts `toBeGreaterThan(0)`, not a literal | —       | —       | **verified: there is no pinned group count to move.** D-6 still constrains other lanes and is announced regardless. |
| metered endpoints   | `test/endpoint/_meta/rate-limit-policy.test.ts:132`                    | **19**  | **19**  | expected unchanged; reported if it moves                                                                            |

Before changing any of these: `grep -rn "toHaveLength\|toBe([0-9]" test/unit test/endpoint` for the
registry being touched, and prefer moving the collision **off a shared literal onto a per-lane
artefact** where one exists — but only where the literal is a claim about the code rather than about
the world (lane contract §2b).

## How a bundle actually claims an endpoint — read before reserving an id

Relayed by the coordinator after M56 met it, and **re-read in the source rather than taken on trust**,
because the relayed form was slightly stronger than the code:

- `bundles.ts` `ruleClaims()` filters on `bundle.areas.includes(row.area)`, and an endpoint's `area`
  is its **first OpenAPI tag** (`lib.ts`, `op.tags?.[0] ?? "—"`). **The `routes` array claims
  nothing — it is documentation.**
- **But `include` narrows.** `ruleClaims` applies `include` and `exclude` path prefixes after the
  area test, so two bundles may share an area as long as their `include` prefixes are disjoint —
  which is how `T30.135` (`areas: ["profile"]`, `include: ["/me/notification-preferences"]`) coexists
  with the rest of `profile`. **43 of the 102 declared bundles carry no `include` and therefore claim
  a whole area**; those are the ones a new bundle collides with.
- The sanctioned escape from a collision is an explicit **`ids`** claim, which beats every area rule
  (`bundles.ts`, `resolveBundles`). Two explicit claims on one endpoint are still a conflict, because
  then nobody decided.

So: before reserving from the `T30.140`–`T30.144` block, check the endpoint's **first tag** and
whether an existing bundle claims that area **without an `include`**.

⚠️ **A correction this document made and had to withdraw, kept because the cause is the useful part.**
It asserted that `SKIPPED_BY_BLOCK_ALLOCATION` did not exist and that the convention was prose in a
comment. **It does exist** — `test/unit/endpoint-bundles.test.ts:304`, a map the test reads at `:377`,
beside `RESERVED_BY_ANOTHER_LANE` at `:243`, with a comment at `:299` saying why the two are
deliberately not folded together. It is also named twice in this lane's own round brief.

The search that produced the wrong answer ended in `| head -8`. Eight lines came back, all real, none
of them the one that mattered — **a truncated search read as a complete result.** The lane contract
warns about this for gate commands; it is the same failure in an investigation, and it is the third
instance the round has produced after a stale database and an empty-corpus guard. Each time the
instrument returned something clean-looking while measuring the wrong thing.

> **Before believing a negative result, confirm the search could have found a positive.** Count the
> matches before reading them; never `head` a search you intend to draw a conclusion from.

**So the obligation is real and this milestone owes it:** the unused tail of `T30.140`–`T30.144` goes
into `SKIPPED_BY_BLOCK_ALLOCATION` as a map entry per id with its reason — **written last**, once the
real count is known, because a skipped id can be un-skipped up to the moment the count is final. The
test asserts a skipped id may **never** exist as a bundle, and that the ids are contiguous across
bundles, reservations and skips together, so a tail left out of the map is a gap the test refuses.
`RESERVED_BY_ANOTHER_LANE` is **empty** at dispatch and this lane does not touch it.

---

# Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-55.1: Exponential decay on the trending score.** The literature prefers it to a hard window
  because it never fully discards history and does not cliff-edge at the boundary. One arithmetic
  change to a materialised score · M66 · effort S.
- **IDEA-55.2: Verified-crawler checks by reverse DNS.** A crawler that spoofs a full browser
  user-agent is undetectable from the string alone. Googlebot and Bingbot publish reverse-DNS
  verification; doing it for the top few would close the gap T55.2a explicitly does not claim to
  close · M66 · effort M.
- **IDEA-55.3: Price history per price list and per unit.** D-1 excludes both from v1 on cardinality
  grounds. A B2B shop whose wholesale list moves independently has no series for it · effort M.
- **IDEA-55.4: A price-drop threshold.** Today any drop alerts. A shop that moves a price by one
  cent should probably not email everybody; a percentage or absolute floor, per instance or per
  rulebook · effort S.
- **IDEA-55.5: Campaign effectiveness as a declared report.** The union of what T55.1b captures and
  what `commerce.revenue_over_time` already knows — "units sold while the price was cut, against
  units sold before it" — which is the question #556 was actually raised to answer. It is a report
  over two existing series and it is deliberately not in this milestone · M59 · effort M.
- **IDEA-55.6: `Coupon.rules` removal.** T55.4a keeps the column for one release as a rollback
  affordance. It should be dropped once a release has passed, and a column nobody drops is a second
  source of truth waiting to be read · effort S.
- **IDEA-55.7: A coupon audience as a first-class admin surface.** T55.4e freezes a `SavedView` onto
  a version. If audiences are used much, they will want naming, listing and reuse of their own —
  which is `CouponQuery` arriving through the front door rather than the back · effort M.

---

# Risks & open questions

1. **All ten decisions are ruled** (2026-09-02) and their conditions are folded into the acceptance
   criteria they affect — D-1's same-transaction fold and concurrent-upsert race (T55.1b AC12–13),
   D-6's default-preference proof (T55.5 AC13–14), and D-5's list-contract routing (T55.6 AC11).
   Nothing here is waiting on an answer.
2. **#555 is a third of the milestone and its risk is the migration.** If the round runs short, the
   honest cut is T55.4d and T55.4e — many-codes and the audience — because T55.4a–c already deliver
   the safe-edit property that is the issue's actual complaint. Cutting T55.4b instead would ship the
   feature without the invariant, which is the one thing this task must not do.
3. **M56 also writes `retention/policy.ts`.** We append inside our own block; if M56 needs to reshape
   the registry for its dry-run, the coordinator sequences it (round brief).
4. **M57's #673 may want the same price resolver.** If its answer is that the import preview must
   resolve a price, neither lane writes a second resolver — the coordinator is told first.
5. **M53's harness landing may turn tests red**, and that reddening is a finding rather than a
   regression: `resetDatabase()` is stricter and `clearMocks: true` is on. If a queue assertion goes
   red after a rebase, it was reading a neighbouring case's call.
6. **D-6 adds to a closed vocabulary**, which is a rule that constrains every branch in flight. It is
   announced to the coordinator the moment it is written, not at merge (lane contract §1).
7. **T55.7 changes numbers an operator may already be using.** AC8 proves nothing changes where
   nothing came back; AC7 requires every altered expectation to carry its reason.
8. **The `list-query.ts` defect is a live hazard for T55.4e** and its failure mode is an audience that
   matches everybody. AC4 asserts the premise, which is the only thing that distinguishes a vacuous
   pass from a real one.
9. **What this milestone deliberately does not do:** no time-series database, no per-product returned
   _value_, no decay on trending, no reverse-DNS crawler verification, no price history per price
   list or per unit, and no `CouponQuery`. Each is either an idea above or a decision with its reason
   recorded.
