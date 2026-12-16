# M43 — the report set's query-cost budget (T43.2g)

Six aggregate reports against the primary database is exactly how a healthy
database becomes a slow one. #92 defers a separate analytics store "until that
stops being viable"; this document is what tells us when.

The harness is [`test/performance/report-query-budget.test.ts`](../../../test/performance/report-query-budget.test.ts).
It runs in the ordinary suite, so a regression fails the gate rather than
waiting for somebody to remember to benchmark.

## Why this is measured in plans and query counts, not p95

`scripts/perf/bench.ts` drives autocannon against a built server and reports p95
latency. It is the right tool for an **endpoint's** budget and the wrong one
here, for two reasons:

- it is serial by design, and several suites competing for one machine's CPU
  produce numbers that describe the machine rather than the query;
- a latency ceiling passes on a fast box with a sequential scan still in it.

What does not move with the machine is the **query plan** and the **query
count**. A report that has stopped using its index says so in the plan whatever
else is running. A report that has grown an N+1 says so in the count. Elapsed
time is recorded beside them, with a ceiling loose enough to catch an accidental
O(n²) and not so tight that a busy machine fails a correct query. Endpoint
latency stays governed by the tier targets in `scripts/perf/budget.ts`.

## The dataset

Measuring against a development database produces budgets that mean nothing:
Postgres sequentially scans a small table on purpose, because it is faster. The
seed is sized so the planner has a real choice, and `ANALYZE` runs before
anything is measured so it makes that choice from statistics.

| Table | Rows |
| --- | --- |
| `orders` | 6,000 (roughly a year at twenty a day) |
| `order_lines` | 12,000 |
| `entries` (products) | 300 |
| `product_units` | 800 |
| `stock_movements` | 2,400 |
| `reservations` | 400 (half expired, half released early) |
| `stock_waitlist_entries` | 300 |

## Measured — 2026-08-31, one worktree of three on the machine

Window: the whole of 2026. `refresh=hard`, so no measurement is a cache hit.

| Report | Queries | Elapsed | Rows |
| --- | --- | --- | --- |
| `tax.vat_by_period` | 1 (2 since #11) | 69 ms | 12 |
| `commerce.sales_by_period` | 1 (2 since #11) | 49 ms | 12 |
| `commerce.best_sellers` | 2 | 38 ms | 50 |
| `commerce.revenue_over_time` | 1 | 57 ms | 12 |
| `people.customer_value` | 1 | 15 ms | 200 |
| `catalog.unsold_stock` | 1 | 10 ms | 200 |
| `catalog.unmet_demand` | 3 | 23 ms | 200 |

The **query count is the budget**, and it is exact. A report is a fixed number
of statements whatever the data volume; any growth in one of these numbers is an
N+1 somebody introduced, and the harness fails naming the report. The elapsed
figures are a record, not a target.

`commerce.best_sellers` costs two because the second asks whether any refund
exists in the window — which is what decides its `basis` (D43.2).
`catalog.unmet_demand` costs three: reservations, waitlist joins, and one lookup
of the display labels for the rows that survived the limit.

## #11 — the two order-sourced reports read in two statements (2026-09-22)

`tax.vat_by_period` and `commerce.sales_by_period` both load through
`loadPaidOrdersForReport`, which used to select each order's frozen
`rules_snapshot` whole. A real snapshot is a couple of kilobytes — the full tax
reasoning with its evidence and rates, pricing, shipping — and the report reads
seven values of it. Measured on the `#11` perf dataset (6 000 orders over a
year, each carrying a snapshot of checkout's full shape, ~1.7 kB), one forced
recompute of the VAT report:

| | load | whole run |
| --- | --- | --- |
| before: the snapshot column, whole | 121 ms | 142 ms |
| after: the scoped read without it, then the seven values by id | 70 ms | ~85 ms |

The count goes from one to two, and that is **not** signal 1 below: it is fixed
at two whatever the window holds. The second statement is keyed by the ids the
first returned because raw SQL cannot take the scope's `where` fragment, and
restating the narrowing in SQL would be a second copy of who may see which
order. `report.repository.ts` has the reasoning, including why `tax` is
extracted once per row — reading each field straight off the column
decompresses the whole stored value seven times.

The harness's own seed writes a thin snapshot, so its elapsed column still
describes the old shape; the figures above are the ones taken with a
realistic one.

## Indexes added, and what they cost on the write path

| Index | Why |
| --- | --- |
| `orders (organization_id, paid_at)` | Every report in the set narrows orders by the acting organisation and then by the settlement window, in that order. Without it a report over one month reads every order the instance has ever taken. |
| `order_lines (product_entry_id)` | Best sellers groups by the product. The table was only ever read by `order_id`, so this grouping had no index at all. |

AC4 asks for the cost on the write path, not only the benefit on the read path.
Both are plain b-trees, so each insert maintains one extra entry per index:

| Write | Rows | Elapsed |
| --- | --- | --- |
| `orders.createMany`, with 6,000 rows already behind it | 500 | 138 ms |

That is 0.28 ms per order including the two new index entries — well inside
anything an operator would notice on a checkout. **This is a single-machine
measurement with the indexes present, not a controlled before/after.** A
rigorous A/B needs the indexes dropped and rebuilt on a quiet machine; what is
recorded here is enough to say the write path is not the problem, and not enough
to attribute a share of it to these two indexes specifically.

## The threshold at which a separate analytics store becomes the answer

A concrete signal, not a feeling. Move the reports off the primary database when
**any one** of these is true:

1. **A report's query count rises and cannot be brought back down.** The counts
   above are the contract. A report that genuinely needs four statements where
   it needed one has outgrown a single-query aggregate.
2. **`orders` passes ~2,000,000 rows**, at which point a full-year aggregate
   reads roughly two orders of magnitude more than it does today and the index
   only bounds the window, not the scan inside it.
3. **A report's measured elapsed time passes one second on the primary database
   with a warm cache.** At that point the cache is carrying the feature and a
   cold key is a visible stall.
4. **Reporting reads start showing up in the primary database's slow-query log
   during ordinary shop traffic.** The reports are a back-office read; the
   moment they are contending with checkout, they are in the wrong place.

Until one of those fires, the primary database is the right home and a second
store would be infrastructure nobody needs. That is IDEA-43.7, and this is the
signal it waits on.
