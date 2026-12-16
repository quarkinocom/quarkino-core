---
id: GET /health
auth: public
feature: "—"
test: test/endpoint/health/liveness.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "LIVENESS, not readiness. Must never consult a dependency — asserted structurally."
---

# GET /health — scenarios

- **Tier:** 0 (infrastructure)
- **Auth:** public
- **Depends on:** nothing, **and that is the contract** rather than an accident.
- **Test:** `test/endpoint/health/liveness.test.ts`

## 🔴 The distinction from `/health/ready` is the whole endpoint

Liveness answers "is this process running?"; readiness answers "can it serve?". An orchestrator
treats them differently: a failing readiness probe takes the instance **out of rotation**, a failing
liveness probe **restarts the process**.

So a liveness check that touches Postgres or Redis turns a dependency outage into a crash loop of a
service that was working perfectly — it restarts, comes up, still cannot reach the database, and is
killed again, while the actual fault is elsewhere and now has a thrashing API on top of it.

S3 asserts that structurally, over the function's source with comments stripped. Stripping is not
fussiness: the first version of that guard matched "Postgres + Redis" inside the JSDoc that
introduces the readiness probe below it — a guard reading its neighbour's explanation.

| #   | Given / When                            | Then                                                           | Class     |
| --- | --------------------------------------- | -------------------------------------------------------------- | --------- |
| S2  | a guest requests `/health`              | 200, `status: "ok"`, `timestamp` parses and is within a minute | happy 200 |
| S3  | the handler's source, comments stripped | mentions no `prisma`, `redis` or `getReadiness`                | contract  |
| S4  | any caller reads the body               | no framework name, dependency name, secret or version          | pii/leak  |

The timestamp is **parsed**, not pattern-matched: a hard-coded string satisfies a regex and tells an
uptime monitor nothing about whether the process is still alive.

**Perf:** benchable, tier 0 — `good: 30ms`, `great: 15ms`.
