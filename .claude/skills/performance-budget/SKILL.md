---
name: performance-budget
description: How to measure and improve endpoint latency in this backend — the real benchmark harness (not vitest timings), the optimization order, the per-tier targets, and the 3-cycle escalation rule. Use when profiling an endpoint, setting a perf budget, or working the M30 endpoint-QA program.
---

# Performance Budget

Performance is a high, cross-cutting NFR on every milestone. This skill defines how we get trustworthy numbers and improve them without cargo-culting caches.

## Measure the right thing

- **Never use `vitest`/`app.inject()` timings as latency.** They have no network, no realistic data volume, and a tiny seed — they lie.
- Use the **autocannon** harness (`scripts/perf/bench.ts`) against a **booted app** with a **realistic seed** (`scripts/perf/seed-perf.ts`), on a fixed box. Warm up first, discard the warmup, then measure.
- Record **p50/p95/p99 + rps** to `docs/endpoints/perf/<id>.json` with meta (commit, date, seed profile). **Store p95**, not a single number; report the median of k runs.
- CI perf is **advisory** (noisy machines); the numbers that count come from the fixed box. Hard-gate only on large regressions.

### 🔴 Three ways a bench produces a beautiful, meaningless number

All three were hit on the first bundle that ran this harness for real (T30.8):

1. **You benchmarked somebody else's process.** Port 4000 was already in use, so the server under
   test never started and autocannon happily measured whatever was answering. The run reported
   `0% 2xx` and the harness's trustworthiness check refused the result — **that check is the only
   reason this is a caught mistake rather than six recorded numbers about the wrong service.** Start
   the server on a port you verified is free, and pass `--base` to match.
2. **A path parameter filled with a placeholder.** `/countries/{code}/provinces` with a literal
   `{code}` 404s in microseconds and reports a wonderful p95. The manifest **refuses** to bench a
   parameterised path without a `resolve` rule (`"code": "country.code"`), and that refusal is a
   feature.
3. **A database that is not the one you think.** The dev database can be many migrations behind —
   in T30.8 it was missing `ip_blocks` and `assets.organization_id`, so `/config/` and `/settings/`
   returned **500** against it. A bench over 500s measures the error path. Give the bench its own
   migrated, seeded database and never point it at dev.

### Running it

```bash
npm run build
PORT=<free> DATABASE_URL=<perf db> NODE_ENV=production RATE_LIMIT_MAX=1000000 PERF_TARGET=dist node dist/server.js
NODE_ENV=production PERF_TARGET=dist npm run perf:bench:all -- --base http://127.0.0.1:<free>
```

`NODE_ENV` and `PERF_TARGET` must be set on **both** processes: the server so it runs production
code, the bench so the record says so. Setting them only on the server records the numbers as
exploratory, which is the harness telling the truth about what it could verify.

⚠️ **Never `pkill -f "dist/server.js"`** — the pattern matches the shell running it too, and kills
your own session (exit 144). Found the hard way, twice.

## Targets (per tier) — the numbers are in code, not in your head

`scripts/perf/budget.ts` is the source. Confirmed as the owner's decision, 2026-09-09.

| tier | what | good (p95) | great (p95) |
| ---: | --- | ---: | ---: |
| 0 | infrastructure | 30 ms | 15 ms |
| 1 | public storefront reads | 50 ms | 30 ms |
| 2 | authenticated account | 80 ms | 40 ms |
| 3 | machine / webhooks | 100 ms | 50 ms |
| 4 | back-office | 100 ms | 50 ms |

`classify()` returns `pass` at or under **good**, `warn` up to 1.5×, `fail` beyond; an unlisted tier
falls back to a global 100 ms. This **supersedes** "under 100 ms is good" as a single number: a
`GET /health` at 90 ms is a failure, and a year-wide aggregate report at 90 ms is a success.

🔴 **The tier is DERIVED — read it from `INVENTORY.md`, never assert it in a scenario document.**
T30.8's documents claimed tiers that disagreed with the generated ones, which would have made the
document a second source for the number the target is read from.

## Optimization order (cheap/correct first, cache last)

1. **Indexes** — add/fix DB indexes; confirm with `EXPLAIN` that the query uses them.
2. **Kill N+1** — batch/join/`include` instead of per-row queries.
3. **Projection** — select only needed columns; avoid hydrating fat rows/JSON you don't return.
4. **Payload & serialization** — response schema (fast-json-stringify), pagination, avoid over-fetching.
5. **ETag / 304** — let conditional requests skip work on unchanged reads.
6. **Cache — last.** Only after the above. Cache deliberately, with a clear key + TTL + invalidation, and never to paper over a missing index or an N+1. Blind caching hides bugs and rots data.

## Measure everything; optimise only what misses

Approved 2026-09-09, and the first bundle is the evidence: eight endpoints measured **2–12 ms**
against their tiers, and **not one needed an optimisation cycle**. Spending three optimise-and-
remeasure cycles proving a 4 ms endpoint is fast is a cycle not spent on the one at 400 ms.

A `notBenchable` reason is a legitimate result and is **not** a gap. Four of T30.8's eight carry one:
rate-limited endpoints measure the limiter, and `/health/ready` measures its two dependencies plus
the `PROBE_TIMEOUT_MS` bound. A stated reason is worth more than a number describing something else.

## The 3-cycle rule

For an endpoint that misses its target: optimize → re-measure → record. Repeat at most **3 cycles**. If it still misses after the third, **stop and escalate to the owner** with the numbers, what was tried, and options — do not keep grinding or reach for a risky cache alone.

## Record

Write the measured p95 (baseline and after-optimization), cycles used, and pass/⚠️/fail into the endpoint's row in `docs/endpoints/INVENTORY.md`. Keep a history so regressions are visible over time.
