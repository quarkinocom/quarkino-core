---
name: testing
description: Testing discipline for this backend — the test pyramid, test-first rules, scenario-first enumeration, coverage policy, and what/how to test (incl. repositories/queues against a real Postgres/Redis). Use for any code change (feature or bugfix) and when setting up the CI quality gate.
---

# Testing Standards

## Every feature adds endpoint tests

This is not an M30-only activity and it does not end when M30 does. Any change that adds or alters an endpoint ships with its `test/endpoint/<area>/<id>.test.ts`, using the shared kit in `test/helpers/` — see the `endpoint-testing` skill. `test/endpoint/_meta/conventions.test.ts` enforces the part that matters most: a write endpoint whose test never reads the row back fails the suite.

## Runner
**Vitest** (`npm test` → `vitest run`, `npm run test:watch`, `npm run test:coverage` for v8 coverage). Import `{ describe, it, expect, vi, beforeEach, ... }` from `'vitest'` explicitly. For module-reset tests use `vi.resetModules()` + `await import(...)`; for mock factories referencing locals use `vi.hoisted(...)`.

## The pyramid
- **Many unit tests** — services, domain logic, auth, validation, data-mapping, pure functions (dependencies mocked).
- **Meaningful integration tests** — repositories against a **real ephemeral Postgres** (Testcontainers or a disposable DB), and queue/worker logic against a **real Redis**. Mocking Prisma/Redis proves little; the bugs that matter (constraints, transactions, migrations, job idempotency) only show against the real thing.
- **Few e2e / HTTP** — exercise routes via Fastify's `app.inject()` (no real network), asserting status/body and authz.

**Endpoints:** any endpoint you add or change also gets a per-endpoint test under `test/endpoint/<area>/<id>.test.ts` — see the `endpoint-testing` skill for the scenario classes, round-trip verification, and the dependency graph. This is not optional and not deferred to a QA phase.

## Scenario-first (mandatory, before writing any test)
Before writing tests for a unit, **enumerate the scenarios explicitly first**: every happy path, every failure/negative path, edge cases, boundary values, authz/permission cases, concurrency/idempotency, and error handling. Write the list down (as `describe`/`it` titles, e.g. `S1..Sn`), then write a test per condition. A test exists only to prove a stated condition — no condition ships untested.

## Test-first (mandatory cases)
- **Bugfixes:** first write a test that reproduces the bug and fails; then fix until green. Every bug gets a regression test.
- **Core domain logic, auth, and data integrity:** test-first.
- Exploratory/glue code may be test-after.

## Coverage policy
- **Maximum *meaningful* coverage** is the goal — cover every path that matters; don't leave enumerated scenarios untested.
- **Do NOT chase 100% via vanity tests** (trivial getters/boilerplate). High meaningful coverage, driven by the scenario list — not a number for its own sake.
- **CI gate:** tests must pass and coverage must meet the threshold before merge. Thresholds **ratchet up over time, never down** — lock well-tested modules with per-file thresholds so they can't regress.

## What to assert
- Assert observable behavior/outcome (returned value, persisted row, emitted job, HTTP response) over incidental call sequences.
- Always test failure paths, authz denials, input validation, and idempotency (jobs/reconcilers must be safe to run twice).

## Speed & determinism
- Unit tests are fast and pure (mock I/O). Reserve real Postgres/Redis for the integration tier, and keep unit runs Docker-free.
- Deterministic only — no reliance on timing/order; truncate/reset DB state between integration tests.

## The sharded harness (since M30 T30.1)
Test **files run in parallel**, each worker on its own clone of the test database (`..._test_w<n>`) and its own Redis logical DB. Consequences you must design for:
- **No file may depend on another file having run first.** There is no shared ordering. A test that needs a fixture creates it.
- **No cross-file global state.** Anything cached in-process or in Redis must be reset in `resetDatabase()` (see the four cache flushes there) — a value cached in one file is invisible to another by design, and relying on it either way is a bug.
- Reproduce a failure deterministically with `TEST_WORKERS=1 npm test` (single database, files in sequence — the pre-sharding behaviour).
- `test/setup/workers.ts` owns the topology arithmetic; `test/harness/worker-isolation.test.ts` proves the boundaries hold. Don't hand-roll a second scheme.

### When the suite fails and the file passes alone (#761)

It has happened twice. Before theorising, get the record:

```bash
npm run test:attribution            # who ran what, and did two processes share a slot
npm run test:attribution <fragment> # everything that shared this file's database
```

Every worker logs slot, pid, database, Redis index and file at each file's start and end. The check
that matters is **two PIDs holding one slot with overlapping windows** — a slot IS a database and a
Redis index, so two processes inside one truncate each other mid-file and the failure surfaces
somewhere else entirely as a foreign-key violation.

🔴 **Windows, not counts.** `isolate: true` gives each file a fresh fork, so one slot legitimately
passes through ~220 PIDs in a run. A rule that counted processes per slot would cry collision on
every healthy run and be ignored within a week.

What is already ruled out, so nobody re-derives it: Redis **is** per-worker (`per-worker-env.ts`
rewrites `REDIS_URL` unconditionally, even at `TEST_WORKERS=1`); `countries` is not protected from
truncation and the template holds none, so no file can pull reference data out from under another;
and `currentWorkerSlot()` now **refuses** rather than defaulting to slot 1 when `VITEST_POOL_ID` is
missing — the silent default that would have put every worker on one database while every existing
isolation assertion still passed.

## 🔴 Break it and watch it fail — and prove the break happened

A test that has never been seen to fail is a claim, not a guard. Break the code, run the test, watch
it go red, restore with `git checkout --` (never from a `/tmp` copy — that silently reverts commits
made since).

**And a sabotage is an edit that must be proved to have happened before its result means anything.**
A string replacement whose anchor does not match is a no-op that reads exactly like "the test does
not catch this" — and acting on that reading means weakening a test that was already correct. It has
happened: prettier had reflowed a `Promise.all([...])` onto one line. `assert old in s` first, or
diff the file, or break it somewhere the compiler will notice.

**A sabotage that passes is information, not a pass.** Either the test is weak, or the guard is
defensive and unreachable — and then the honest answer is to find the case that reaches it, or stop
claiming a failure the guard cannot produce.

## Definition of tested
A change is not done until: relevant tests exist and are green, the coverage gate passes, and (for bugs) a regression test guards it. See the `definition-of-done` skill.
