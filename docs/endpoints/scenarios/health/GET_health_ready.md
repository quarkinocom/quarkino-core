---
id: GET /health/ready
auth: public
feature: "—"
test: test/endpoint/health/readiness-bounded.test.ts
dependsOn: []
settings:
  - DATABASE_URL
  - REDIS_URL
i18n: n/a
notes: "#760 — it hung instead of reporting unready. Every probe is now bounded at PROBE_TIMEOUT_MS."
---

# GET /health/ready — scenarios

- **Tier:** 0 (infrastructure)
- **Auth:** public
- **Depends on:** Postgres and Redis — by definition; naming them is what it does.
- **Test:** `test/endpoint/health/readiness-bounded.test.ts`, plus the pre-existing
  `test/integration/health-ready.test.ts` for the 200/503 mapping.

## 🔴 The defect this bundle found (#760)

T30.8 AC 2 asks that the 503 be proved **"by pointing the probe at a closed port rather than by
mocking the probe itself"**, and the distinction turned out to be the whole finding.

`test/integration/health-ready.test.ts` mocks `createRedisConnection` and makes `ping` **reject**.
That proves the `catch` maps a rejection to 503. It cannot prove a real dead Redis **produces** a
rejection — and it does not. `createRedisConnection()` sets `maxRetriesPerRequest: null`, which is
required for BullMQ's blocking reads and makes ioredis retry a queued command forever. Measured:

```
closed port                      → STILL PENDING after 5s — IT HANGS   (5003ms)
port where something answers     → REJECTED                            (20ms)
```

So the failure needed a genuinely closed port to appear, which is why nobody saw it. And it matters
more than a wrong status code: a readiness probe is polled every few seconds, so from the moment
Redis fails the API accumulates never-completing requests at the polling rate — during exactly the
incident the probe exists to report.

**The fix is a bound, not a handler.** A dependency that cannot say it is healthy within
`PROBE_TIMEOUT_MS` (1s) is not healthy, whether it said so or said nothing. The queue connection is
untouched, and S5 asserts it stays untouched — the cheap way to "fix" this was to drop
`maxRetriesPerRequest`, which would have repaired readiness by silently breaking every worker.

| #   | Given / When                                             | Then                                                                               | Class     |
| --- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------- |
| S1  | both dependencies respond                                | 200, `{ status: "ok", db: true, redis: true }`                                     | happy 200 |
| S2  | Redis rejects                                            | 503, `redis: false`, and no `ECONNREFUSED` in the body                             | happy 503 |
| S3  | `REDIS_URL` points at a **genuinely closed port**        | 503-shaped result within the bound — never a hang                                  | contract  |
| S4  | `DATABASE_URL` points at a **genuinely closed port**     | `db: false`, bounded, no mock of `checkDatabase`                                   | contract  |
| S5  | the queue connection factory's source, comments stripped | still sets `maxRetriesPerRequest: null`                                            | security  |
| S6  | `PROBE_TIMEOUT_MS` itself                                | between 250ms and 2s — above a real round trip, inside any orchestrator's patience | contract  |

**Round-trip:** not applicable — nothing is written.

**Perf:** **not benchable in the ordinary way.** Load-testing readiness measures Postgres and Redis,
not this endpoint, and the p95 under load is the dependencies' latency plus a bound. Recorded with a
`notBenchable` reason rather than a number that would describe something else.

## A Redis that accepts and never answers (F-326)

`test/endpoint/health/request-path-redis-bounded.test.ts`. The probe was bounded; the two things every
request waits on first were not: the rate limiter (an `onRequest` hook) and the language header (the
locale config, read in `onSend`). Both now use `createBoundedRedisConnection()` (`commandTimeout` of 1 s).

The limiter **fails closed**: a store that does not answer in the bound is a **503
`common.temporarily_unavailable`**, never "no limit", so sign-in and the codes sent by SMS stay limited
during an outage. `/health/ready` is exempt (`config: { rateLimit: false }`; `/health`, the liveness probe, stays limited but skips the limit when the store fails, so an outage is not a restart loop; the tiering
hook stamps them `x-rate-limit-exempt`, not `x-rate-limit-route-managed` (a pinned list), and leaves the tier derivation as it was), so the probe
answers 503 from its own bounded check, within about a second. The other caches in `src/lib/cache` keep
the unbounded connection: a rejection there is already "no cached value".
