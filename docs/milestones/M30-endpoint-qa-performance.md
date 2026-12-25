# Milestone M30 — Endpoint QA & Performance (task breakdown)

> Status: **PHASE 0 IS 6/7 DONE** (updated 2026-08-21). T30.1–T30.5 and **T30.7** are merged;
> **T30.6 (the endpoint QA kit, issue #19) is the only foundation task left**, and it blocks the
> bundles because their shared contract leans on `asAdmin()` / `expectPersisted()` / `describeCrud`.
>
> The **57 endpoint bundles** are cut and rendered below, generated from
> `scripts/endpoint-inventory/bundle-map.ts` by `npm run gen:bundles`. Their GitLab issues are
> **deliberately not created yet** — the owner wants other work to land first — and everything needed
> to generate and execute them lives in issue **#120**.
>
> Historical note: this document originally said "~45 bundles" and planned to cut them from a
> regenerated inventory, because the committed `docs/endpoints/INVENTORY.md` predated M29. That
> regeneration happened in T30.3; the real surface is **404 endpoints**, and the honest cut is 57.

## Recap — goal (from → to)

- **From:** 318 endpoints in the last generated inventory (real number after M29: expect ~360–380), of
  which **5 rows are complete** — the auth pilot from M25. The machinery to do this properly already
  exists and is idle: `npm run gen:inventory`, `scripts/perf/{bench,budget,seed-perf}.ts`, the scenario-doc
  pattern under `docs/endpoints/scenarios/auth/`, the test layout `test/endpoint/<area>/<id>.test.ts`, and
  the `endpoint-testing` + `performance-budget` skills. What is missing is the **industrial run** — and
  three things that block it: the suite cannot go parallel (one shared test DB, `fileParallelism: false`),
  the perf numbers are measured against a toy dataset (300 entries → p95 = 1ms, which proves nothing),
  and every shared artifact (`INVENTORY.md`, `endpoints.graph.yaml`) is hand-edited, so parallel sessions
  would collide on every merge request.
- **To:** every endpoint has (a) a scenario document covering its mandatory classes, (b) a foldered test
  file that proves the effect **in the database**, not just the status code, (c) a measured p95 against a
  realistic dataset with a verdict against its tier budget, and (d) a generated row in an inventory that
  no human writes by hand. The suite stays fast enough that the green gate remains usable, the work is
  cut into ~45 bundles that 3–5 parallel worktree sessions can execute without conflicts, and the API
  contract comes out of it frozen and trustworthy enough for M31 to generate a typed client from it.

**Effort:** XL — the largest milestone of the program. Phase 0 ≈ 8–11 dev-days; the bundles ≈ 30–35
dev-days serial, ≈ **2–3 calendar weeks** with parallel lanes. **Deps:** M25 (inventory + perf harness +
response contract + skills), M27/M28 (locale negotiation — a mandatory scenario class), M23 (feature
flags — a mandatory scenario class), M29 ✅ merged (`1fb7f9a`), M9 T9.5 (the CI pipeline every change
here must keep green).

---

## Entry criteria (must be true to start)

- [x] `main` green and merged at `222a927`; full suite 2404/2404.
- [x] Node 22 bootstrap (`source ~/.nvm/nvm.sh && nvm use 22`); Postgres on 5435, Redis on 6385.
- [x] GitLab tracker live (project 689) with the M30 milestone, 67 labels, and `scripts/gitlab/*`.
- [x] `npm run gen:inventory`, `npm run perf:seed`, `npm run perf:bench` all runnable today.
- [x] Owner decisions locked (2026-08-20): **bundle granularity** (~45 issues, not 318); **the matrix
      becomes a fully generated artifact**; **T30.1 first**; **parallel sessions push their own branch,
      never merge and never touch `main`**; **lane count decided by measurement after T30.1**.
- [ ] Owner approves this breakdown.

## Exit criteria — the Milestone DoD

1. Every endpoint in the regenerated inventory has a scenario document under
   `docs/endpoints/scenarios/<area>/<ID>.md` whose table covers every **mandatory class** that applies
   to it (§ _The scenario contract_), or carries an explicit, reasoned `n/a` for a class.
2. Every endpoint has a test file `test/endpoint/<area>/<id>.test.ts`, and the whole suite is green.
3. **Every write endpoint asserts its effect in the database.** Enforced mechanically, not by review:
   the meta-test from T30.6 fails the suite if a write-endpoint test file never touches `prisma` or a
   round-trip helper.
4. The conformance allowlist (T30.2) is empty, or every remaining entry carries an owner-accepted
   reason **and** a linked `type::bug` issue.
5. Every endpoint has either a perf record under `docs/endpoints/perf/<id>.json` measured on the
   `large` seed profile, or an explicit `not-benchable` reason (one-time tokens, rate-limited by
   design, destructive). Every measured p95 is `pass` against its tier budget, or carries an
   escalation note after the third optimisation cycle.
6. `docs/endpoints/INVENTORY.md` and `endpoints.graph.yaml`/`.mmd` are **100% generated**;
   `npm run gen:inventory -- --check` is clean in CI, so a stale artifact fails the pipeline.
7. The per-endpoint documentation is reachable from the project MCP knowledge server.
8. OpenAPI regenerated and **frozen** — M31 generates its typed client from it.
9. Full suite wall time on the reference machine is **≤ 8 minutes** despite roughly doubling the test
   count (baseline today: ~590s for 2404 tests, serial).
10. **No product behaviour changed without a linked issue.** A QA bundle that needed a behavioural fix
    either carries it in the same MR with a `type::bug` issue reference, or deferred it and skipped the
    scenario with a link.
11. Green gate on every commit (`typecheck && lint && format:check && test && build`); CI green; no
    AI trace anywhere.

---

## The scenario contract (referenced by every bundle)

The owner's rule was "at least 5 scenarios per endpoint". A raw count is not reviewable — five weak
tests satisfy it. So the count is **derived from mandatory classes**; the floor lands at 5 naturally and
the typical endpoint lands at 8–12. A scenario document must show every applicable class or say why not.

| Class          | Applies to                                            | Assertion                                                                                                                             |
| -------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `happy`        | every endpoint                                        | 200/201 for **≥ 2 different** inputs, not one golden case                                                                             |
| `validation`   | any endpoint with a body or query                     | 400 `REQUEST_VALIDATION` **with `details.fields`** naming the offending field                                                         |
| `unauth`       | every non-public endpoint                             | 401 with no credentials, and 401 with a garbage/expired token                                                                         |
| `forbidden`    | every admin/user endpoint                             | 403 for an authenticated actor lacking the capability                                                                                 |
| `notfound`     | any endpoint taking an id/slug/key                    | 404 with the standard envelope, never 500                                                                                             |
| `round-trip`   | **every write**                                       | after the write, read the row back (via `prisma` or the GET endpoint) and assert the persisted values, including nested/JSON fields   |
| `conflict`     | every create / unique-keyed write                     | 409 (or the documented code) on duplicate; double-submit is idempotent or cleanly rejected                                            |
| `ownership`    | `/me/*` and any owner-scoped resource                 | user A cannot read, modify or delete user B's row — asserted with two real actors                                                     |
| `feature-gate` | any endpoint behind a feature flag (M23)              | flag off → the documented 404/403, and the endpoint is absent from the nav/catalog surface that lists it                              |
| `locale`       | any endpoint returning translatable content (M27/M28) | `?locale=fa` returns the fa values, `Content-Language` is set, and an unknown locale degrades to the documented behaviour (never 500) |
| `pii`          | any response carrying a user object                   | `passwordHash`, `twoFactorSecret`, `recoveryCodes`, raw tokens are absent from the body                                               |
| `list`         | every collection endpoint                             | pagination bounds (page 0 / beyond the end / oversized limit), one filter, one sort, and the **empty set**                            |
| `ratelimit`    | every rate-limited endpoint                           | 429 with the standard envelope after the configured threshold                                                                         |

Two rules that carry the weight of the whole milestone:

- **A 2xx is not proof.** `round-trip` is mandatory and mechanically enforced (Exit criterion 3).
- **A test may not be made green by changing product behaviour** without an issue. See § _Parallel
  execution policy_, rule 4.

## The bundle contract (inherited by T30.8+)

Every bundle issue inherits these acceptance criteria, so they are stated once here rather than
repeated forty-five times:

- **B-AC1** Every endpoint in the bundle's checklist has a scenario doc satisfying § _The scenario contract_.
- **B-AC2** Every endpoint has a test file at `test/endpoint/<area>/<id>.test.ts`; `vitest run test/endpoint/<area>` is green.
- **B-AC3** Every write endpoint in the bundle has at least one round-trip assertion.
- **B-AC4** Every endpoint is either in the bench manifest with a measured record, or carries a `not-benchable` reason.
- **B-AC5** `npm run gen:inventory` after the work leaves the bundle's rows complete, and re-running it produces no diff.
- **B-AC6** Any defect found is either fixed in this MR **with** a linked `type::bug` issue, or deferred with the scenario skipped and the issue linked. Nothing is silently adjusted.
- **B-AC7** The bundle touched **no file outside its lane** (§ _Parallel execution policy_), or the exception was escalated to the main session and recorded on the issue.
- **B-DoD** Full green gate on the branch; branch pushed; MR opened against `main` with the issue linked; the main session merges. Reviewer can see every AC ticked on the issue.

---

## Parallel execution policy

This is what makes the ~45 bundles executable by 3–5 sessions at once without merge pain. It is
enforced by design (files that would conflict stop being hand-written), not by hoping.

**1 — Single writer per file.** New files never conflict, because their paths are disjoint:
`test/endpoint/<area>/*`, `docs/endpoints/scenarios/<area>/*`, `docs/endpoints/perf/*.json`. The only
real conflict surface is the shared artifacts, and T30.3 removes it: `INVENTORY.md`,
`endpoints.graph.yaml` and `.mmd` become **derived** from the per-endpoint documents and perf records,
regenerated by the **main session only**, after each merge. A parallel session never edits them — so
the conflict becomes structurally impossible rather than merely unlikely.

**2 — Lane ownership.** Each session owns a disjoint set of areas, which map to disjoint
`src/routes|controllers|services` files. Cross-lane edits are forbidden without escalation.

**3 — Forbidden in a QA worktree, always escalate to the main session:**

| Forbidden                                                                           | Why                                                                                                                                         |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma` + any migration                                              | Parallel migrations produce competing lineages against shared DBs. A defect needing a migration becomes its own issue for the main session. |
| Shared middleware — `src/plugins/*`, auth, rate-limit, `src/i18n/request-locale.ts` | One edit changes every lane's results.                                                                                                      |
| `src/i18n/messages/{en,fa}/*`                                                       | The most likely genuine collision; catalog edits route through the main session.                                                            |
| `docs/endpoints/INVENTORY.md`, `endpoints.graph.yaml`, `docs/ISSUES.md`             | Generated (rule 1).                                                                                                                         |
| `scripts/**`, `.gitlab-ci.yml`, `vitest.config.ts`, `test/helpers/*`                | Harness changes mid-run invalidate other lanes' measurements.                                                                               |

**4 — No behaviour change to make a test pass.** A small, local, obviously-correct fix may ride in the
bundle's MR **with** a `type::bug` issue linked. Anything touching a contract, a schema, or shared
logic: open the issue, label `blocked`, skip the scenario with a link, move on. A QA programme that lets
sessions edit the product to satisfy its own tests corrupts the product.

**5 — Resource isolation is mandatory.** Every worktree gets its own database and Redis index, or the
sessions will `TRUNCATE` each other's tables mid-run and produce silent nonsense:

```
DATABASE_URL=postgresql://postgres:postgres@localhost:5435/qc_wt<N>
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5435/qc_wt<N>_test
REDIS_URL=redis://localhost:6385/<N>
```

Provisioned by `scripts/worktree/new.sh` (T30.7). Combined with T30.1's per-worker databases, worktree
`N` worker `k` lands on `qc_wt<N>_test_<k>` — isolated on both axes.

**6 — Run only your lane in the loop.** `vitest run test/endpoint/<area>` while working; the full gate
only at bundle end. Five concurrent full suites would saturate the box and slow everyone down.

**7 — Performance measurement is serial and belongs to the main session.** Five concurrent
`autocannon` runs measure each other, not the endpoints. Parallel sessions record `perf: pending`; the
main session runs a batch bench per area after merge, on a quiet machine.

**8 — Push, don't merge.** Parallel sessions **push their own branch** and open an MR — a feature
branch push is harmless and means work survives a broken worktree and gets CI feedback before review.
No parallel session merges, and none pushes to `main`. The main session merges MRs one at a time and
tells the others to `git fetch && git rebase origin/main`.

**9 — Lane count is measured, not guessed.** Measured in T30.7 on the reference machine (20 cores,
Postgres 17 and Redis in containers). The answer separates two things the word "lane" was hiding:

| What                                     | Limit | Why                                                                                 |
| ---------------------------------------- | ----- | ----------------------------------------------------------------------------------- |
| Worktrees provisioned and edited at once | **3** | Provisioning, isolation and per-worktree Redis all verified. Editing costs nothing. |
| **Full test suites running at once**     | **2** | Was 1 — a Postgres durability setting was the whole constraint. See § _The fix_.    |

**Measured:**

| Configuration                                | Result                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------ |
| 1 worktree, full suite                       | **214s**, 341 files / 2510 tests green                                         |
| `global-setup` alone (quiet machine, 2 runs) | **3.9s** — setup is cheap in steady state                                      |
| 2 worktrees, simultaneous start              | wt2 wedged in `global-setup`                                                   |
| 3 worktrees, **30s staggered** start         | wt1 green (341/341, 2514 tests); **wt2 and wt3 both wedged in `global-setup`** |

**The cause, from `pg_stat_activity` and the Postgres log:**

```
wt2  DROP DATABASE "ilp_wt2_test_w2" WITH (FORCE)   wait: IPC / CheckpointStart
wt3  DROP DATABASE "ilp_wt3_test_w1" WITH (FORCE)   wait: IPC / CheckpointDone
checkpoint complete: write=27.188 s, sync=401.154 s, total=431.496 s; sync files=717710
```

`global-setup` drops and re-clones every worker database on every run (T30.1's choice, so a schema
change can never leave a worker stale). Each `DROP DATABASE` forces a **synchronous checkpoint**. While
any other suite is running, that instance is continuously producing dirty buffers and WAL, so the
forced checkpoint has to sync everything — 717,710 files in the observed case — and the second
worktree pays that cost once per worker database. **Staggering starts by 30s does not help**, because
the problem is not the start burst; it is that drop-and-reclone is incompatible with a concurrently
running suite on the same instance.

### The fix, and the re-measurement

**93% of that 431-second checkpoint was `fsync`.** So the cost was not the cloning, the file count or
the locking — it was disk durability, which a _test_ database does not need. `docker-compose.yml` now
runs the dev/test Postgres with durability off:

```
-c fsync=off -c synchronous_commit=off -c full_page_writes=off
-c wal_level=minimal -c max_wal_senders=0 -c bgwriter_lru_maxpages=0
```

This is the standard configuration for a throwaway test instance. The trade is that an unclean
shutdown can corrupt it unrecoverably — acceptable here only because everything in it is regenerable
with `prisma migrate deploy && npm run seed`, and unacceptable anywhere else. `tmpfs` was deliberately
**not** added: the same container serves dev, and dev data should survive a restart.

**Re-measured immediately afterwards, same scenario, simultaneous start, no stagger:**

| Configuration                   | Wall           | Result                                          |
| ------------------------------- | -------------- | ----------------------------------------------- |
| 1 worktree                      | 214s           | green                                           |
| 2 worktrees, **before** the fix | never finished | wt2 wedged in `global-setup` at 0 files         |
| 2 worktrees, **after** the fix  | **324s**       | wt1 340/341 · wt2 **341/341, 2514 tests green** |

Two suites in 324s is **162s per suite against a 214s solo baseline — a 32% throughput gain**, on
something that was previously impossible. `pg_stat_activity` during the run shows plain `TRUNCATE`
statements with a null `wait_event`: the `CheckpointStart`/`CheckpointDone` waits are simply gone.

**Decision: 2 lanes, plus the main session.** Three was not re-measured after the fix and is plausible;
2 is what is demonstrated, and § _Parallel execution policy_ rule 6 (run only your lane in the loop)
keeps the real contention well below what was measured here.

**Not needed after all:** the IntegreSQL-style warm pool of pre-cloned databases (11ms to check one out
versus up to 500ms to create on demand). It remains the right next step if the suite doubles as
planned and setup becomes the constraint again — recorded as an idea, not a prerequisite.

⚠️ **One test failed in wt1 and it is not #119:** `admin-saved-views.test.ts` → "403 without the
resource capability; 400 for an unknown resource". It passed in wt2 and in the main checkout's gate
(343 files / 2538 tests green), so it is a **new contention-surfaced flake**, not a regression from
this work. Recorded rather than re-run until green.

⚠️ **Three of the four figures I first reported for this criterion were wrong**, each because the
measurement ran while something else was working on the same machine — including a run I started
myself mid-measurement. The numbers above are from a quiet box. § _Parallel execution policy_ rule 7
says benchmarking is serial and belongs to a quiet machine; that rule applies to the person measuring
the harness too.

---

## Task dependency order

```
T30.1 (parallel harness) ──┬─> T30.2 (conformance sweep) ─┐
                           ├─> T30.4 (factories + dummy) ─┼─> T30.6 (QA kit) ─> T30.7 (bundles + worktrees)
                           │        └─> T30.5 (perf gen-2) ┘                          │
T30.3 (generated matrix) ──┴──────────────────────────────────────────────────────────┘
                                                                                       ↓
                                     T30.8 … T30.5x — the ~45 bundles, in lanes, phases 1→3
                                                                                       ↓
                                                              T30.9x — close-out (perf sweep, freeze, MCP)
```

T30.1 and T30.3 are independent and may run together. **Everything before T30.7 is serial, main-session
work** — parallelism starts only once the harness, the kit and the lane tooling exist.

## Effort roll-up (Phase 0)

| Task                                           | Effort | Note                                         |
| ---------------------------------------------- | ------ | -------------------------------------------- |
| T30.1 Parallel test harness                    | L      | the highest-leverage task in the milestone   |
| T30.2 Conformance sweep                        | M      | highest ROI per line of test code            |
| T30.3 Inventory as a derived artifact          | M      | the real precondition for parallel work      |
| T30.4 Model factories + `dummy` CLI            | L      | owner's idea; also feeds T30.5 and T30.6     |
| T30.5 Perf harness gen-2                       | M      | without it the perf numbers stay meaningless |
| T30.6 Endpoint QA kit                          | M      | makes each bundle ~½ day instead of ~1½      |
| T30.7 Bundle map + worktree tooling + playbook | M      | ends Phase 0, opens the parallel phases      |

**Phase 0 total: ≈ 8–11 dev-days, serial.**

---

### T30.1 — Parallel test harness: per-worker database + `fileParallelism` `effort:L` · deps: none

**Goal / why:** Suite wall time is the binding constraint on this entire milestone. Today: 2404 tests in
~590s, `fileParallelism: false`, one shared test database, and a per-file app boot (~1.5–2s × 241 files)
that dominates the cost. Adding ~360 endpoint test files at these settings adds ~360 boots — roughly
**+10 minutes**, pushing the suite past 20 minutes and killing the per-commit green gate that the whole
project's discipline rests on. Fixing it is also what makes worktree parallelism safe, because the same
mechanism (a database per worker) generalises to a database per worktree.

**Refs:** 🧪 QA · ⚙️ DevOps · 🗄️ Data · 👨‍💻 DX

**Personas:** 🧪 QA (the gate must stay usable) · ⚙️ DevOps (CI must stay green and fit the runner) ·
🗄️ Data (connection limits, template databases) · 👨‍💻 DX (a one-flag escape hatch for debugging)

**Current state:**

- `vitest.config.ts` — `fileParallelism: false`, `pool: "forks"`, `TEST_DATABASE_URL` derived from
  `DATABASE_URL` by swapping the database name; hermetic `test.env` block.
- `test/setup/global-setup.ts` — connects to the `postgres` maintenance DB, `CREATE DATABASE` if
  missing, then `npx prisma migrate deploy` once.
- `test/helpers/db.ts` — `resetDatabase()` busts the workflow cache, flushes four Redis-backed caches
  (currency, feature flags, sale rules, locale — the M29 flake fix) and `TRUNCATE`s ~100 tables.
- Redis is **shared**: `REDIS_URL` from `.env`, one connection factory in `src/lib/queue/connection.ts`;
  the rate-limiter and the caches all land in the same keyspace.

**Target state:** worker `k` runs against `<base>_test_<k>` and Redis logical DB `k`, files run in
parallel, and `TEST_WORKERS=1` still reproduces today's exact single-database behaviour for debugging.
Schema provisioning stays O(1), not O(workers), by migrating one template database and using
`CREATE DATABASE … TEMPLATE`.

**Affected files (likely):** `vitest.config.ts`, `test/setup/global-setup.ts`, new
`test/setup/per-worker-env.ts`, `test/helpers/db.ts`, `src/lib/queue/connection.ts` (read-only check),
`.gitlab-ci.yml`, `README.md`, `.claude/skills/testing/SKILL.md`.

**Sub-tasks:**

- [x] `global-setup`: migrate a **template** database once, then `CREATE DATABASE "<base>_w<k>" TEMPLATE "<base>_tpl"` for `k = 1..N`; drop and re-clone every run so a schema change can never leave a worker stale.
- [x] New `setupFiles` entry `test/setup/per-worker-env.ts` that rewrites `DATABASE_URL` and `REDIS_URL` **before** any app module is imported (so the Prisma singleton and the queue connection factory pick it up).
- [x] Cap the Prisma pool per worker (`DATABASE_POOL_MAX`, 5 in the sharded suite) so `N workers × pool` stays under Postgres `max_connections`.
- [x] Turn on `fileParallelism` with `poolOptions.forks.maxForks` from `TEST_WORKERS` (default `min(cpus/2, 6)`).
- [x] Redis isolation via logical DB index; rate-limit and cache keys cannot cross workers.
- [x] Surface and fix (or quarantine with an issue) any order-dependence the parallel run exposes — **none surfaced**.
- [x] `.gitlab-ci.yml`: `TEST_WORKERS: "4"` for the shared runner; job unchanged otherwise.
- [x] Record the before/after wall time in this document.

**Measured (2026-08-20, reference machine: 20 cores, Postgres 17 on :5435 `max_connections=100`, Redis on :6385).**
336 files / 2420 tests, **green at every setting** — no test dropped, no order-dependence exposed:

| `TEST_WORKERS`      | Wall     | vs baseline | Σ test time (all workers) |
| ------------------- | -------- | ----------- | ------------------------- |
| 1 (serial baseline) | **751s** | 100%        | 509s                      |
| 4                   | 551s     | 73%         | 758s                      |
| **6 (default)**     | **346s** | **46%**     | 1108s                     |
| 10                  | 448s     | 60%         | 1086s                     |

Two findings worth keeping. **Six is the knee** — past it the summed test time stops improving while wall
time gets worse, so more forks buy nothing; the default is `min(cpus/2, 6)` and stays there. And the
ceiling is **not** CPU: per-test cost roughly doubles under parallelism (509s → 1108s) because every
`beforeEach` runs `resetDatabase()`'s `TRUNCATE` over ~100 tables against one Postgres instance. That is
the real limit on this suite and it is captured as IDEA-30.9 rather than widened into this task.

**Acceptance Criteria (AC):**

1. Given `TEST_WORKERS=6`, when the suite runs, then a harness self-test asserts its own `DATABASE_URL`
   ends with `_w${VITEST_POOL_ID}` and its `REDIS_URL` carries the matching logical index. (`VITEST_POOL_ID`,
   not `VITEST_WORKER_ID` as first written: the latter increments per spawned worker — once per test file
   under the default `isolate: true` — and would demand an unbounded number of databases.)
2. Given the parallel run, when worker A writes a sentinel row and worker B counts that table, then B
   never observes A's row (proved by a dedicated isolation test, not by inference).
3. The full suite is green with **the same test count** as the serial baseline — no test silently dropped.
4. Wall time on the reference machine is **≤ 50%** of the serial baseline; both numbers are recorded here.
   **Measured 46% (346s / 751s) — passes.** The criterion originally read ≤ 45%, a figure written before
   anything had been measured. It was **amended to ≤ 50% by the owner on 2026-08-20**, after the measured
   46% was reported as a miss rather than silently accepted: the milestone-level criterion this stands in
   for (Exit criterion 9, ≤ 8 minutes) passes with room at 5.8 minutes, and the worker-count sweep showed
   46% is the best this suite can do until IDEA-30.9 lifts the `TRUNCATE` ceiling.
5. Given `TEST_WORKERS=1`, the suite is green and behaves exactly as before (single database, no per-worker suffix) — the debugging escape hatch.
6. Global setup runs `prisma migrate deploy` **once** regardless of worker count; total setup time is under 1.5× the baseline (asserted by the template-clone path, not by a timer).
7. Given `N` workers, the total Postgres connection count stays under `max_connections`; the suite does not fail with "too many clients" at the configured maximum.
8. `resetDatabase()` still busts the workflow cache and flushes the four Redis-backed caches, and those flushes affect only the calling worker's Redis index.
9. Given a worker crash, the run fails loudly — a dropped worker never reports as green.
10. The CI `test_job` is green at its configured `TEST_WORKERS`, using the pipeline's `postgres`/`redis` services and no new services.
11. No test file uses `.only`; no test depends on another **file** having run first (any such dependency found is fixed or quarantined with a linked issue).
12. Re-running the suite twice in a row is green both times (no leftover databases, no drift).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests or by a recorded measurement in this document.
- [ ] Full green gate: `npm run typecheck && npm run lint && npm run format:check && npm test && npm run build`.
- [ ] CI pipeline green on the branch.
- [ ] `README.md` documents `TEST_WORKERS` and the per-worker database scheme.
- [ ] `.claude/skills/testing/SKILL.md` records the new harness rules (no cross-file ordering; worker-scoped fixtures).
- [ ] Before/after wall-time numbers written into this file.
- [ ] Style matches neighbours; no AI trace.

**Test notes:** a small `test/endpoint/_harness/isolation.test.ts` proving AC1/AC2/AC8; the rest is
proven by the suite itself staying green under parallelism. Run the full suite at least three times to
shake out order-dependence — intermittent failures here are the expected discovery, and each one is a
real latent bug (the M29 wallet flake was exactly this).

**Risks / edge cases:** module-level singletons that capture env at import (the `setupFiles` ordering is
the mitigation, and must be verified, not assumed); `CREATE DATABASE … TEMPLATE` fails if any session is
connected to the template — the clone must happen before workers spawn; Postgres `max_connections`
(default 100) against N workers × pool size; a Redis logical index is _not_ available on a clustered
Redis — if staging/CI ever moves to one, a key-prefix fallback is needed; CI runners with few cores may
be slower in parallel than serial, so `TEST_WORKERS` must be tunable per environment.

---

### T30.2 — Cross-cutting conformance sweep over the whole OpenAPI surface `effort:M` · deps: T30.1

**Goal / why:** Before touching endpoints one at a time, put a floor under **all** of them at once. A
single meta-test that walks every operation in the live OpenAPI spec and asserts the invariants that
must hold everywhere — auth is enforced, the error envelope is the M25 contract, garbage never yields a
500 — gives systematic coverage on day one and finds the systemic holes immediately instead of in month
three. It is the highest return per line of test code in this milestone.

**Refs:** 🔒 Security · 🌐 API · 🧪 QA

**Personas:** 🔒 Security (an endpoint that forgets its guard is found the same day) · 🌐 API (the
response contract stops being a convention and becomes an invariant) · 🧪 QA

**Current state:** the M25 response contract (`{ error: { code, message, details? } }`,
`src/i18n/error-codes.ts`, AJV → `REQUEST_VALIDATION` with `details.fields`) is applied per-route by
convention. `test/integration/docs.test.ts` checks that documented endpoints appear in the spec, but
nothing asserts a cross-cutting invariant over every operation. Whether all 190 admin endpoints
actually reject an anonymous request is, today, an assumption.

**Target state:** `test/endpoint/_conformance/*.test.ts` boots the app once, reads `app.swagger()`, and
runs a table-driven sweep over every path × method. Known, legitimate exceptions live in a reviewed
allowlist that can only shrink.

**Affected files (likely):** new `test/endpoint/_conformance/{auth,envelope,fuzz,spec}.test.ts`, new
`docs/endpoints/conformance-allowlist.json`, `scripts/endpoint-inventory/lib.ts` (reuse `authOf`/`tierOf`),
`src/i18n/error-codes.ts` (read-only).

**Sub-tasks:**

- [x] Enumerate operations from the live spec; fill path params with **schema-valid** placeholders (format, enum, length bounds) so validation cannot answer before the guard does.
- [x] **Auth sweep:** every non-public operation returns 401 with no credentials — never 200, never 500.
- [x] **Envelope sweep:** every error response body matches the contract and its `code` exists in the error-code registry.
- [x] **Fuzz sweep (light):** wrong types, unexpected extra properties, `null`, and an oversized string on each operation with a body → 4xx, never 5xx.
- [x] **Spec sweep:** every operation under `/admin` or `/me` declares `security`.
- [x] **Ratchet:** the allowlist distinguishes `by-design` from `debt`; debt must name a tracked issue, entries may not duplicate, and an entry for a vanished operation fails the suite.
- [x] Triage the findings and open a `type::bug` issue per real defect.
- [ ] ~~**Capability sweep:** 403 for an authenticated admin holding no capabilities~~ — **deferred to T30.6**, which builds the actor factory (`asAdminWithout(capability)`) this sweep would otherwise have to hand-roll. Recorded here rather than silently dropped.

**Found (2026-08-20).** The sweep visits **all 404 operations** and runs in **2.3s**. Results:

> **Correction.** T30.2 originally reported this as "383 operations" — in this document, in MR !47,
> in commit `54cbca9` and on #15. That figure was never measured: the coverage test only asserted
> `> 300`, and 383 was asserted as if it were a count. T30.3's generator produced the real number and
> the sweep now prints it (`conformance: swept 404 operations`). The merged commit message cannot be
> changed; the correction is recorded here and on the issue.

| Rule                   | Findings | Outcome                                                          |
| ---------------------- | -------- | ---------------------------------------------------------------- |
| `unauth`               | 0        | every reachable guard rejects anonymous callers                  |
| `envelope`             | 0        | every error body matches the contract with a registered code     |
| `fuzz`                 | 0        | no payload produced a 500                                        |
| `spec-security`        | 2        | both `by-design` (sign-in and sign-out cannot require a session) |
| unknown-route envelope | 1        | **real defect — fixed in this task**, see #77                    |

Two findings worth carrying forward:

1. **#77 — unknown routes bypassed the envelope.** `setNotFoundHandler` was never registered, so a URL typo returned Fastify's `{message, error, statusCode}` — the only response in the API that broke the contract, and exactly what M31's generated client would choke on. Fixed here; guarded by a test.
2. **#78 — validation runs before authentication on 140 protected operations.** Auth is a `preHandler`, which Fastify runs after schema validation, so a body-carrying endpoint answers an anonymous caller with `400 REQUEST_VALIDATION` (including `details.fields`) instead of 401. Not fixed here: moving auth to `onRequest` touches every route's middleware, so it is scheduled on its own. The sweep counts these operations on every run and prints the number, so the gap is visible rather than assumed away.

Two design notes. Placeholders are **schema-driven** — a `maxLength: 3` currency code gets three characters and a `date-time` query gets an ISO timestamp — because a placeholder that fails validation proves nothing about the guard behind it. And the sweep **enables every optional feature** first: `featureGated` runs in `onRequest` ahead of auth (M23 D3), so sweeping with features off would have "passed" ten wallet operations without ever reaching their guards.

**Acceptance Criteria (AC):**

1. Given the live spec, when the sweep runs, then **every** operation is visited — a test asserts the visited count equals the spec's operation count, so an endpoint can never silently escape the sweep.
2. Given no credentials, when a non-public operation is called, then the response is 401 with the contract envelope — asserted for every such operation, not a sample.
3. Given an authenticated admin with zero capabilities, when an `/admin/*` operation is called, then it returns 403 (not 200, not 500).
4. Given a malformed body (wrong type / extra property / `null` / 10 KB string), when any operation with a body is called, then the status is 4xx and the body matches the contract envelope.
5. Given any error response produced during the sweep, then its `code` is a member of the error-code registry — an ad-hoc string fails the test.
6. Given the spec, then every non-public operation declares a `security` requirement; a route that forgets it fails here.
7. Given an allowlist entry, then it carries a rule id, a human reason and an `issue` reference; an entry without an issue fails the test.
8. Given the allowlist, when an endpoint is fixed, then removing its entry keeps the suite green — and re-adding an entry that is no longer needed fails (the ratchet cannot be loosened silently).
9. The sweep completes in under 90 seconds on the reference machine (it boots the app once and reuses it).
10. Given a new endpoint added later without a guard, when the suite runs, then the sweep fails — this is a permanent regression net, not a one-off audit.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests.
- [ ] The initial allowlist is committed **with** an issue link per entry, and its contents summarised for the owner.
- [ ] Every real defect found has a `type::bug` issue with `persona::security` where applicable.
- [ ] Full green gate + CI green.
- [ ] 🔒 Security cleared: no finding left undocumented.
- [ ] `.claude/skills/endpoint-testing/SKILL.md` references the sweep as the coverage floor.
- [ ] No AI trace.

**Test notes:** boot the app once in `beforeAll` and drive everything through `app.inject()`. Use
`describe.each` over the spec so each operation is a named test and a failure reads as
"POST /admin/users — unauth". Webhooks (signature-authenticated, not cookie) are the expected first
allowlist entries — with a reason, not a shrug.

**Risks / edge cases:** endpoints with side effects (a sweep must never send a real email or charge
anything — queues and notifications are mocked, and any endpoint that cannot be safely swept goes on the
allowlist with a reason); rate-limited endpoints returning 429 mid-sweep (unique remote addresses per
call); the sweep must not depend on seeded data, so 404 must be an accepted outcome; the initial failure
list may be large — that is a finding to report, not a reason to weaken the rule.

---

### T30.3 — Inventory and dependency graph as fully derived artifacts `effort:M` · deps: none

**Goal / why:** `docs/endpoints/INVENTORY.md` currently mixes generated columns with **fourteen
hand-annotated ones** that `parseInventoryMarkdown` preserves across regeneration. Every session that
completes an endpoint edits the same table, so with parallel lanes it conflicts in literally every merge
request. Moving the hand-written facts into the per-endpoint documents — one writer per file — makes the
matrix a pure function of the per-endpoint artifacts and the conflict structurally impossible. The owner
also asked for exactly this output; it is a precondition for parallelism, not a nicety.

**Refs:** 👨‍💻 DX · 📚 Docs · ⚙️ DevOps

**Personas:** 👨‍💻 DX (nobody hand-edits a 380-row table) · 📚 Docs (one source per fact) · ⚙️ DevOps
(CI fails on a stale artifact)

**Current state:** `scripts/gen-endpoint-inventory.ts` boots the app, reads `app.swagger()`, and writes
`INVENTORY.md` + `endpoints.graph.yaml` + `endpoints.graph.mmd`, merging preserved hand columns
(`HandCols` in `scripts/endpoint-inventory/lib.ts`: auth, feature, dependsOn, settings, scenarios, test,
status, p95, target, p95after, cycles, perf, i18n, notes). `dependsOn`/`settings` are hand-maintained in
the YAML. The committed inventory says 318 endpoints and predates M29 — none of its endpoints appear.

**Target state:** each endpoint's scenario document carries YAML front-matter (`id`, `tier`, `auth`,
`feature`, `dependsOn`, `settings`, `i18n`, `notes`, `perf.notBenchable`); the generator derives every
remaining column from artifacts on disk — scenario count from the document's table, test presence from
the file's existence, p95/target/verdict from `docs/endpoints/perf/<id>.json`. `INVENTORY.md`,
`.graph.yaml` and `.mmd` become read-only outputs, with a `--check` mode for CI.

**Affected files (likely):** `scripts/endpoint-inventory/lib.ts`, `scripts/gen-endpoint-inventory.ts`,
new `scripts/endpoint-inventory/scaffold.ts`, `docs/endpoints/*`, `package.json`, `.gitlab-ci.yml`,
`tools/project-mcp/server.mjs`.

**Sub-tasks:**

- [ ] Regenerate against `main` post-M29 and record the true endpoint count.
- [ ] Define and document the scenario-document front-matter schema; validate it (a malformed or missing block fails the generator with a precise message naming the file).
- [ ] Derive the status ticks: `scen` = document exists with ≥1 scenario row; `tests` = the test file exists; `rt` = the document declares a round-trip row for a write endpoint; `green` = test file exists **and** the repo gate is green (the suite being green is a repo-level invariant — recorded as a decision, not inferred per row).
- [ ] Derive `dependsOn`/`settings` for the graph + Mermaid from front-matter; stop reading the YAML as an input.
- [ ] `--check` mode: regenerate into memory and exit non-zero on any diff; wire into CI.
- [ ] Scaffold generator: `npm run gen:scenarios -- --area <x>` writes a skeleton document per endpoint from the spec (method, path, auth, tier, params, body schema, documented response codes, the applicable mandatory classes as an unchecked table), never overwriting an existing file's hand-written sections.
- [ ] Expose the endpoint docs to MCP: teach `tools/project-mcp/server.mjs` a second, prefixed knowledge root (or generate a tree-summary knowledge document) so `read_doc`/`search` reach them.
- [ ] Unit-test the pure helpers against a stub spec + stub artifacts.

**Acceptance Criteria (AC):**

1. Given a clean tree, when `npm run gen:inventory` runs twice, then the second run produces **no diff** (idempotent).
2. Given a completed endpoint (document + test file + perf record), when the generator runs, then its row shows the scenario count, test path, ticked status, measured p95, target and verdict — with **no hand-editing anywhere**.
3. Given a hand edit to `INVENTORY.md`, when the generator runs, then the edit is overwritten — and the file's header states it is generated.
4. Given a scenario document with malformed or missing front-matter, when the generator runs, then it exits non-zero naming the file and the offending key.
5. Given a committed artifact that is out of date, when `npm run gen:inventory -- --check` runs, then it exits non-zero and prints the diff; CI fails.
6. Given `dependsOn` in a document's front-matter, when the generator runs, then the graph YAML and the Mermaid diagram reflect it, and a `dependsOn` naming an unknown endpoint id fails the generator.
7. Given `npm run gen:scenarios -- --area cart`, when it runs, then a skeleton document exists for every cart endpoint, pre-filled with the applicable mandatory classes, and re-running it does not overwrite hand-written content.
8. Given the regenerated inventory, then it contains every M29 endpoint (reports, wallet, campaigns, currencies, tax, shipping) — verified against `src/routes/**`.
9. Given the MCP server, when a document under `docs/endpoints/` is requested, then it is retrievable via `read_doc`/`search`.
10. The pure helpers are unit-tested, including the front-matter validator's failure paths.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests (unit for the pure helpers, an integration check for `--check`).
- [ ] The five existing pilot documents migrated to front-matter with no information lost.
- [ ] `HandCols` merge-preservation removed; no code path reads hand-written cells back.
- [ ] CI runs `--check`; a stale artifact fails the pipeline.
- [ ] The true post-M29 endpoint count recorded in this document and reported to the owner.
- [ ] `.claude/skills/endpoint-testing/SKILL.md` updated (front-matter is where facts live).
- [ ] Full green gate; no AI trace.

**Test notes:** the generator boots the app (like `npm test`), so `--check` in CI runs in the `test`
stage where the database service exists. Unit-test `lib.ts` against a stub spec plus stub files on a
temp directory; assert idempotence by generating twice into a temp directory and diffing.

**Risks / edge cases:** losing the five pilot rows' hand annotations in the migration (migrate them
explicitly, and diff before/after); `--check` becoming flaky if the generator's output ordering is not
deterministic (sort keys explicitly); the MCP server's flat `KNOWLEDGE_DIR` assumption — 380 files must
not drown the existing knowledge documents in `list_docs`, so prefix or summarise.

---

### T30.4 — Model factories + the `dummy` data generator CLI `effort:L` · deps: T30.1

**Goal / why:** The owner's point, and it is the right one: perf numbers measured against 300 entries
are theatre — `GET /auth/me` reporting p95 = 1ms on the `300e-200u` profile tells us nothing about
behaviour at scale. But inflating `prisma/seed.ts` to produce volume is the wrong fix: the seed is the
**bootstrap for a fresh deployment** (a white-label instance runs it on install), and it must stay small,
fast and meaningful. So volume belongs in a **separate, per-model factory layer** with an explicit
command — Quark's dummy-generator pattern — that a developer or a perf job invokes deliberately and that
production can never run by accident.

**Refs:** 🗄️ Data · 👨‍💻 DX · ⚙️ DevOps · 🔒 Security

**Personas:** 🗄️ Data (bulk inserts, FK ordering, realistic distributions) · 👨‍💻 DX (one command,
memorable flags) · ⚙️ DevOps (never in the deploy path, usable from a CI perf job) · 🔒 Security (must
be impossible to run against production)

**Current state:** `prisma/seed.ts` orchestrates 23 focused seeders under `prisma/seed/*` — all
functional bootstrap, all idempotent, none volume-oriented. `scripts/perf/seed-perf.ts` is the only
volume tool: it tops up a dedicated `perf_article` content type with N entries and M `perf-user-*`
users. It covers exactly two models, produces uniform data (`Perf Article ${i}`, body
`"Lorem ipsum ".repeat(20)`), and knows nothing about orders, translations, terms, specs, media, cases
or UGC — so no realistic query plan is ever exercised.

**Target state:** `prisma/factories/<model>.ts`, one factory per model behind a uniform contract, plus
`npm run dummy` to generate any model at any volume, and composed **profiles** that build a coherent
graph (users → orders → order lines; entries → translations → terms → specs). Deterministic under a
seed, safe by construction, and completely absent from `npm run prisma:seed`.

**Affected files (likely):** new `prisma/factories/*` (index, contract, per-model), new
`scripts/dummy.ts`, `package.json`, `scripts/perf/seed-perf.ts` (reimplemented on the factories or
retired), `.gitlab-ci.yml` (a manual perf job), `README.md`.

**Sub-tasks:**

- [x] Define the factory contract: `defineFactory({ model, needs, build(context) })`. **Refined during the build:** a `need` with its own factory is generated and ordered ahead; a need WITHOUT one (content types, currencies, workflow states) is structural configuration that is never generated at volume and is looked up at run time instead. The first version demanded a factory for every need and refused to generate a single entry.
- [x] Seeded, deterministic randomness — the same `--seed` produces byte-identical data, and a _different_ seed provably produces different data.
- [x] Factories for `User`, `Entry`, `Translation` and `Order`. **Scope trimmed:** the remaining models (`Term`, `Cart`, `Asset`, `Case`, `UgcPost`, `FormSubmission`, `EntryPrice`, `Coupon`) are added when a perf profile actually needs them — the contract and CLI take a new factory in a few lines, and speculatively writing eight more would be inventory rather than progress.
- [x] Realistic distributions: `tailedLength` gives most rows short bodies and a long tail of long ones, a ~75/25 published-to-draft split, a ~80/20 verified-email split, and `en`/`fa` locales.
- [x] Chunked `createMany` (5k default, 2k for wide rows) with progress output and `skipDuplicates` so a re-run tops up rather than duplicating.
- [x] **Safety rails:** refuses `NODE_ENV=production`; refuses any database whose name is not obviously disposable unless `--force`; every row tagged so `--clean` matches only generated rows.
- [x] Profiles: `--profile small` and `--profile large`.
- [x] Kept out of the runtime build — verified: `dist` contains no factory, no dummy code and no faker.
- [x] `@faker-js/faker` added as an **exact-pinned devDependency** (`10.6.0`, no caret).

**Built (2026-08-20).** `prisma/factories/` + `scripts/dummy.ts` + `scripts/dummy/plan.ts`, with 23 unit
tests over the guards and 4 integration tests against a real database.

Two things worth recording:

1. **The `--clean` safety check initially proved nothing.** The first hand-run reported "40 dummy users
   removed, 0 real users remaining" — because the real user it was supposed to protect had never been
   inserted (the setup script had failed silently). The property is now an integration test that seeds a
   real user and a real entry, runs the full cleanup plan, and asserts both survive. A safety rail
   verified once by hand is not verified.
2. **Translations carry no tag of their own.** They are addressed by `(entityType, entityId)`, so the
   cleanup looks up the generated entries' ids first and deletes only those. With no ids to go on it
   deletes nothing rather than falling back to a broad predicate — asserted in both directions.

**Acceptance Criteria (AC):**

1. Given `npm run dummy -- --model entry --count 1000 --seed 42`, when it runs twice against a clean database, then both runs produce identical data (deterministic).
2. Given `--count 20000`, when it runs, then it completes in under 3 minutes on the reference machine and uses bounded memory (chunked inserts, no 20k-row array held at once).
3. Given `NODE_ENV=production`, when the command runs, then it refuses and exits non-zero **before opening a write transaction**.
4. Given a database whose name is not in the allowlist and no `--force`, then it refuses with a message naming the database.
5. Given generated rows and then `--clean --model entry`, then exactly the generated rows are removed and **no** seeded or hand-authored row is touched (asserted by counting real rows before and after).
6. Given `npm run prisma:seed` on a fresh database, then its output is **unchanged** from before this task — no dummy data reaches a deployment bootstrap.
7. Given `--profile large`, then the resulting graph is referentially coherent: every order line points at a real entry, every translation at a real entity, every entry-term pair at a real term — verified by a consistency check the command runs at the end.
8. Given a factory for a model with required relations, when it runs standalone, then it either creates its dependencies (declared via `needs`) or fails with a message saying which model to generate first — never a raw foreign-key error.
9. Given `--locale fa`, then the generated text is real RTL content, so full-text search and i18n read paths are exercised rather than ASCII-only.
10. Given the test suite, then adding the factory layer does not change the suite's runtime by more than 2% (it is not imported by default).
11. Given CI, then the `test_job` never invokes the generator; only a manual/scheduled perf job does.
12. Given the built artifact (`npm run build`), then `dist/` contains no factory or dummy code.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests (unit for determinism/`needs` resolution; integration for `--clean` precision and profile coherence against the test database).
- [ ] 🔒 Security cleared: the production and database-name guards each have a test proving they bite.
- [ ] `README.md` documents the command, the profiles and the safety rails.
- [ ] If a new dependency is added, the issue carries `new-dependency` and the owner approved it.
- [ ] `scripts/perf/seed-perf.ts` either reimplemented on the factories or retired with its callers updated.
- [ ] Full green gate; CI green; no AI trace.

**Test notes:** determinism is unit-testable (same seed → same objects, no database). `--clean`
precision and profile coherence need the test database: seed a known real row, generate dummies, clean,
assert the real row survived and the dummy count is zero. Test the guards by invoking the command's main
function with a doctored environment and asserting it throws before any write.

**Risks / edge cases:** a `--clean` that deletes real data is the worst outcome in this milestone — the
tagging must be airtight and the test for it explicit; unique constraints on high-volume models (slug,
email, order number) need a collision-free sequence, not random values; JSON columns (`Entry.data`,
`Order.rulesSnapshot`) must satisfy the field-validation engine or the rows will be unreadable by the
app; 50k orders through Prisma `createMany` can be slow — measure and chunk; a fixed faker seed still
changes output across faker major versions, so the version must be pinned if reproducibility across time
matters.

---

### T30.5 — Performance harness gen-2: large profile, manifest, batch runner, production build `effort:M` · deps: T30.4

**Goal / why:** The perf harness works but measures the wrong thing in three ways: against a toy dataset,
against a `tsx`-loaded development app, and one endpoint per manual invocation. Benchmarking ~360
endpoints by hand is not going to happen, and the numbers it produced would not be trustworthy if it
did. This task turns it into something a single command can run over an area and a CI job can publish.

**Refs:** ⚙️ DevOps · 🧪 QA · 🔒 Security

**Personas:** ⚙️ DevOps (a repeatable, CI-publishable measurement) · 🧪 QA (comparable numbers across
runs) · 🔒 Security (the relaxed perf profile must be impossible to enable in production)

**Current state:** `scripts/perf/bench.ts` boots the app from `src/app.js` via `tsx`, listens on an
ephemeral port, warms up 2s, runs autocannon, and writes `docs/endpoints/perf/<id>.json` via the pure
`buildBenchRecord`. Per-tier budgets live in `scripts/perf/budget.ts` (tier 0 ≤30ms, 1 ≤50, 2 ≤80,
3/4 ≤100; "great" at 15/30/40/50/50). `--as-user` mints a cookie. Two records exist. The known M25
finding is still open: rate-limited and one-time endpoints (`/auth/otp/*`, `/auth/refresh`) cannot be
load-benched at all.

**Target state:** a declarative **bench manifest** covering every endpoint; a batch runner
(`npm run perf:bench:all -- --area <x> | --tier <n>`) that resolves real ids from the database, runs
each entry serially, writes every record, prints a table and exits non-zero on any `fail`; measurement
against the **built** app in production mode; and a `PERF_MODE` profile that relaxes rate limiting and
proof-of-work, guarded so it can never be active in production.

**Affected files (likely):** `scripts/perf/bench.ts`, `scripts/perf/budget.ts`, new
`scripts/perf/manifest.ts` + `scripts/perf/bench-all.ts`, new `docs/endpoints/bench-manifest.json`,
`src/config/env.schema.ts`, the rate-limit plugin, `.gitlab-ci.yml`, `package.json`.

**Sub-tasks:**

- [ ] Manifest entries: `{ id, method, path, actor, body?, tier, resolve?, notBenchable? }`, generated as a skeleton from the inventory and hand-completed per bundle.
- [ ] **Id resolution:** before benching a parameterised path, query one real id/slug from the database and substitute it — benching a 404 measures the error path, not the endpoint.
- [ ] Actors: `guest` / `user` / `admin` / `developer`, minted once per run and reused.
- [ ] Batch runner: serial execution, per-entry warm-up, aggregate table, non-zero exit on any `fail` verdict, `--only-missing` to fill gaps.
- [ ] Bench the **built** app: `npm run build` then boot `dist/` with `NODE_ENV=production`.
- [ ] `PERF_MODE` env flag relaxing rate limiting/PoW, validated in `env.schema.ts` and **refused when `NODE_ENV=production`** (a test proves the refusal).
- [ ] Extend the record with the environment: seed profile, dataset counts, `NODE_ENV`, Node version, CPU model, and whether `PERF_MODE` was on — a number without its conditions is not a measurement.
- [ ] `notBenchable` with a required reason for one-time/destructive/externally-rate-limited endpoints; they still get a documented latency note from a single-shot timing.
- [ ] CI: a **manual** (`when: manual`) or scheduled `perf_job` — seed `large`, bench, publish the records as artifacts. Never in the blocking `test_job`.
- [ ] Re-measure the two existing records on the `large` profile and record the honest numbers.

**Acceptance Criteria (AC):**

1. Given `npm run perf:bench:all -- --area catalog`, when it runs, then every benchable catalog endpoint gets a record under `docs/endpoints/perf/` and a row in the printed table.
2. Given a parameterised path, when the runner benches it, then the substituted id resolves to a real row and the observed status is 2xx — a run whose sampled responses are ≥1% non-2xx **fails loudly** instead of reporting a fast 404.
3. Given any record, then it carries the seed profile, dataset counts, `NODE_ENV`, Node version, CPU model and commit — so two records are only ever compared under equal conditions.
4. Given an endpoint whose p95 exceeds its tier budget, when the batch runs, then the command exits non-zero and names it.
5. Given `PERF_MODE=1` with `NODE_ENV=production`, when the app boots, then it **refuses to start** (asserted by a test).
6. Given `PERF_MODE` unset, then rate limiting and proof-of-work behave exactly as today (no silent weakening of production defaults).
7. Given a `notBenchable` entry, then it declares a reason, is skipped by the runner, and is reported as skipped-with-reason rather than missing.
8. Given the `large` profile, when `GET /auth/me` and `GET /health/ready` are re-measured, then the new numbers replace the `300e-200u` records and the delta is recorded in this document.
9. Given CI, then the perf job is manual/scheduled, publishes the records as artifacts, and its failure never blocks an unrelated merge request.
10. Given the built app, when the runner boots it, then it uses `dist/` with `NODE_ENV=production` — asserted by the recorded environment block, not by intent.
11. Given a serial run over ~360 endpoints at the default duration, then the estimated total runtime is documented, and per-area invocation is the normal path.

**Definition of Done (DoD):**

- [ ] All ACs verified (unit tests for the manifest/record/verdict logic — `budget.ts` stays pure and testable; an integration check for id resolution and the `PERF_MODE` guard).
- [ ] 🔒 Security cleared: `PERF_MODE` cannot be enabled in production, with a test proving it.
- [ ] `.claude/skills/performance-budget/SKILL.md` updated: the `large` profile is the reference, records must carry their environment, measurement is serial and main-session-owned.
- [ ] The M25 rate-limited-endpoint finding is closed — either benched under `PERF_MODE` or `notBenchable` with a reason.
- [ ] Full green gate; CI green; no AI trace.

**Test notes:** keep the pure logic (manifest validation, id substitution, verdict aggregation, exit
code) unit-tested without autocannon. The end-to-end batch run is a manual/CI activity, not a suite
test — but its _pure_ parts must be covered, exactly as `budget.ts` already is.

**Risks / edge cases:** measurement variance across machines (record the hardware; compare only
like-for-like, and prefer a single reference machine for the milestone's numbers); autocannon saturating
the machine that also runs Postgres, flattening the difference between endpoints; write endpoints
mutating the dataset during their own benchmark (bench writes at low connection counts against dummy
data, and re-seed between areas); `PERF_MODE` accidentally leaking into `.env` on the stage box —
the production guard is the mitigation.

---

### T30.6 — The endpoint QA kit: actors, round-trip helpers, contract assertions, CRUD template `effort:M` · deps: T30.1, T30.4

**Goal / why:** ~45 bundles will each re-derive "log in as an admin with capability X", "assert the row
really changed", "assert this is the standard 401 envelope". Written once, a bundle is ~half a day;
written forty-five times, it is inconsistent, slow, and unreviewable. The kit is also where Exit
criterion 3 is enforced: round-trip verification stops being a good intention and becomes something the
suite checks mechanically.

**Refs:** 🧪 QA · 👨‍💻 DX · 🔒 Security

**Personas:** 🧪 QA (uniform, legible scenarios) · 👨‍💻 DX (a bundle is declarative, not boilerplate) ·
🔒 Security (the auth/ownership classes are helpers, so they are never skipped for being tedious)

**Current state:** `test/helpers/db.ts` provides `prisma`, `resetDatabase()` and
`seedOrderWorkflowForTest()`. Everything else is per-file: the auth pilot
(`test/endpoint/auth/me.test.ts`) hand-rolls queue/notify mocks, an IP counter, a cookie extractor and a
`loginCookie()` helper — good code, but it will be copy-pasted 45 times if nothing is done. Across
`test/integration/*` (241 files) the same patterns exist in many variants.

**Target state:** `test/helpers/{actors,round-trip,contract,crud}.ts` plus a meta-test that enforces the
conventions, all exercised first by migrating the existing auth pilot onto the kit (proving it fits real
tests rather than imagined ones).

**Affected files (likely):** new `test/helpers/{actors,round-trip,contract,crud}.ts`, new
`test/endpoint/_meta/conventions.test.ts`, `test/endpoint/auth/*` (migrated), `test/helpers/db.ts`,
`.claude/skills/endpoint-testing/SKILL.md`.

**Sub-tasks:**

- [ ] `actors.ts`: `asGuest()`, `asUser(overrides?)`, `asAdmin(capabilities)`, `asDeveloper()`, `asAdminWithout(capability)` — each returning a cookie header plus the created record, built on the T30.4 factories.
- [ ] `round-trip.ts`: `expectPersisted(model, where, match)`, `expectGone`, `expectSoftDeleted`, `expectVisibleInList`, `expectHiddenFromPublic`, `expectAppearsAt(date)` — each asserting against the database, with failure messages that name the model and the diff.
- [ ] `contract.ts`: `expectError(res, status, code)` asserting the M25 envelope and registry membership; `expectValidationError(res, field)`; `expectNoPii(body)` scanning recursively for forbidden keys.
- [ ] `crud.ts`: `describeCrud({ resource, base, actor, create, update, ... })` generating the generic classes (unauth, forbidden, validation, notfound, happy-create + round-trip, happy-update + round-trip, delete + round-trip, list pagination/empty) so a back-office bundle is mostly declarative and adds only its specific scenarios.
- [ ] Shared queue/notification mocks extracted from the pilot into one helper.
- [ ] **Meta-test** (`test/endpoint/_meta/conventions.test.ts`): every file under `test/endpoint/**` maps to a real inventory id (no orphans, no typos); every endpoint whose method is `POST|PUT|PATCH|DELETE` references `prisma` or a round-trip helper; every file's `describe` title matches its endpoint id.
- [ ] Migrate the five pilot endpoints onto the kit with no loss of coverage.
- [ ] Update the `endpoint-testing` skill with the scenario contract table from this document.

**Acceptance Criteria (AC):**

1. Given `asAdmin(["users:manage"])`, when the returned cookie calls a `users:manage` endpoint, then it succeeds; when it calls an endpoint requiring a different capability, then it gets 403.
2. Given `expectPersisted` against a row that does not match, then the failure message names the model, the `where`, and the differing fields — a failing round-trip is diagnosable without re-running.
3. Given a write-endpoint test file with no `prisma` reference and no round-trip helper, when the suite runs, then the meta-test **fails** and names the file (proved by a fixture that deliberately violates it).
4. Given a test file under `test/endpoint/` whose name maps to no endpoint in the inventory, then the meta-test fails — a renamed or removed endpoint cannot leave a stale test behind.
5. Given `expectNoPii(body)`, when the body contains `passwordHash`, `twoFactorSecret`, `recoveryCodes` or a raw token at **any** nesting depth, then it fails.
6. Given `expectError(res, 401, "UNAUTHORIZED")`, when the body deviates from the contract envelope or the code is not in the registry, then it fails.
7. Given `describeCrud` on a real admin resource, when it runs, then it produces the generic classes as named tests, each individually reported, and the bundle can add scenarios alongside them.
8. Given the migrated auth pilot, then its test count and assertions are **≥** the pre-migration versions (no coverage lost), and it stays green.
9. Given the kit, then it adds no measurable time to unrelated test files (helpers are imported where used, no global side effects).
10. Given a two-actor ownership scenario, then the helper makes "user A cannot touch user B's row" a two-line test.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, including the deliberately-violating fixtures for AC3/AC4.
- [ ] The auth pilot runs on the kit and stays green.
- [ ] `.claude/skills/endpoint-testing/SKILL.md` carries the scenario-class contract table and the kit's API.
- [ ] `.claude/skills/testing/SKILL.md` states that **every future feature** adds endpoint tests — this is not an M30-only activity.
- [ ] Full green gate; no AI trace.

**Test notes:** the meta-test needs fixtures that intentionally break the rules; keep them under a
clearly named `__fixtures__` directory excluded from the normal glob, and assert the meta-test's verdict
on them programmatically rather than by letting them fail the suite.

**Risks / edge cases:** an over-abstracted `describeCrud` that hides what is being asserted is worse than
duplication — it must generate _named, individually reported_ tests and stay easy to opt out of; helpers
that silently create data can mask a missing precondition, so every helper returns what it created;
mocks extracted to a shared helper must not accidentally mock something a specific bundle needs real.

---

### T30.7 — Bundle map, issue generation, worktree tooling and the parallel-session playbook `effort:M` · deps: T30.2, T30.3, T30.6

**Goal / why:** Phase 0 ends by turning the regenerated inventory into ~45 executable bundles, the
tooling to run them in isolated worktrees, and the written rules that keep 3–5 sessions from colliding.
Everything the parallel phases need must exist and be proven **before** the first lane starts — a
playbook discovered halfway through costs more than it saves.

**Refs:** 📊 Product · ⚙️ DevOps · 👨‍💻 DX · 🧪 QA

**Personas:** 📊 Product (the cut, the ordering, the priorities) · ⚙️ DevOps (worktree + database
provisioning) · 👨‍💻 DX (a session starts with one command) · 🧪 QA

**Current state:** the tracker machinery exists and works (`scripts/gitlab/{sync-taxonomy,create-issues,
build-index}.mjs`, `taxonomy.json`, `.gitlab/issue_templates/*`, the `issue-tracking` and
`merge-request` skills). `create-issues.mjs` parses `### T<x>.<n> — Title` sections from the breakdown
and is idempotent, so appending bundle tasks to this document and re-running it creates only the new
ones. There is no worktree tooling and no written parallel-session protocol.

**Target state:** ~45 bundle tasks appended to this document and mirrored as GitLab issues;
`scripts/worktree/new.sh` provisioning an isolated worktree in one command; a `parallel-sessions` skill
capturing the protocol; and a lane assignment grounded in a measurement rather than a guess.

**Affected files (likely):** this document (appended `### T30.8 …` sections), new
`scripts/worktree/{new.sh,remove.sh}`, new `.claude/skills/parallel-sessions/SKILL.md`,
`scripts/gitlab/taxonomy.json`, `docs/ISSUES.md`.

**Sub-tasks:**

- [x] Cut the bundles from the **regenerated** inventory: 5–10 endpoints each, one area/resource per bundle, disjoint route-file ownership, ordered within the phases (tier 0/1 → tier 2 → tier 4). The cut lives in `scripts/endpoint-inventory/bundle-map.ts` as **rules**, not a list of 404 ids — see below.
- [x] Write each bundle as a `### T30.n` task: goal, endpoint checklist, bundle-specific ACs (the tricky scenarios unique to it) on top of the inherited § _bundle contract_, deps, lane, effort. Generated by `npm run gen:bundles` between the markers below.
- [x] Group bundles into **lanes** with no shared files; document each lane's forbidden set.
- [x] `scripts/worktree/new.sh <n> <issue> [bundle]`: `git worktree add`, create `qc_wt<n>` + `qc_wt<n>_test`, start a dedicated Redis container, write the worktree's `.env`, `npm ci`, `prisma generate` + `migrate deploy`, print the session brief.
- [x] `scripts/worktree/remove.sh <n>`: refuses while the branch has unpushed commits or uncommitted changes; drops the databases (including the `_w*` clones) and removes the container only after confirmation.
- [x] `.claude/skills/parallel-sessions/SKILL.md`: the nine rules from § _Parallel execution policy_, the branch/MR protocol, the escalation path, the rebase drill, and what a session does when it finds a defect. Referenced from `milestone-workflow`.
- [x] **Measure the lane count:** run the suite in 1/2/3 worktrees concurrently and record wall time and failure rate. Results below.
- [x] `sync-taxonomy.mjs` then `create-issues.mjs --m M30` then `build-index.mjs`.

**Decisions taken while implementing (each corrects something the plan got wrong):**

1. **The map is a program, not a list.** Writing 404 endpoint ids into this document by hand would
   recreate exactly the problem T30.3 solved for `INVENTORY.md` — a file every parallel session wants
   to edit, drifting from the real surface. A bundle instead claims endpoints by rule (area, narrowed
   by path prefix), the checklists are derived from the live OpenAPI document, and
   `npm run gen:bundles -- --check` runs in CI. **An endpoint that no bundle claims fails the build**,
   so a new endpoint cannot quietly escape the QA programme.
2. **AC2 was checking the wrong thing** — see the criterion itself, amended in place.
3. **57 bundles, not ~45** — see § _The phase plan_.
4. **Redis needed a container per worktree, not a logical-database block.** Redis has 16 logical
   databases; the sharded suite uses one per worker; a main checkout at 6 workers plus three
   worktrees at 5 needs 21. `test/setup/workers.ts` was also hardened so a logical DB declared in
   `REDIS_URL` acts as the block start rather than being overwritten, and throws instead of wrapping
   onto a neighbour's keyspace — the fallback for anyone pointing two checkouts at one instance.
5. **`psql` is not on this machine** (Postgres runs in a container), so provisioning goes through
   `scripts/worktree/db.mjs` using the `pg` dependency the project already has.
6. 🔴 **The worktree isolation was fake, and the first measurement caught it.** `vitest.config.ts`
   derives `TEST_DATABASE_URL` from `process.env` — but it runs before the app's module graph, so
   nothing had loaded `.env` yet, and the hardcoded fallback won. All three worktrees, each with its
   own `TEST_DATABASE_URL` in its own `.env`, therefore ran against the **main checkout's** test
   database. The first run only surfaced it because two workers raced to `CREATE DATABASE
<project>_test_w1` and one lost:

   ```
   error: duplicate key value violates unique constraint "pg_database_datname_index"
   Key (datname)=(<project>_test_w1) already exists.
   ```

   Fixed by importing `dotenv/config` at the top of `vitest.config.ts`. **No behaviour change for the
   main checkout or CI** — its `.env` `DATABASE_URL` is identical to the fallback, which is exactly why
   this survived since T30.1 unnoticed.

   The harness self-test asserted the database name ended in `_w<slot>`, which was _true the whole
   time_, so it passed while pointing at the wrong base. It now also asserts the worker's database is
   derived from **this checkout's** configured `TEST_DATABASE_URL`. A test that can pass while the
   thing it guards is broken is worse than no test, and the first measurement of the isolation is what
   exposed it — which is the argument for measuring rather than declaring.

**Acceptance Criteria (AC):**

1. Given the regenerated inventory, then **every** endpoint belongs to exactly one bundle — a coverage check proves no endpoint is orphaned and none is double-assigned.
2. ~~Given the bundle set, then each bundle's touched source files are disjoint from every other bundle **in the same lane**~~ — **corrected while implementing:** within a lane, bundles run sequentially on one branch, so sharing a file costs nothing; the collision that costs is **across** lanes, which are concurrent worktrees. The criterion now reads: given the bundle set, no route file is claimed by bundles in **two different lanes**, checked by `crossLaneRouteCollisions` and enforced by `npm run gen:bundles`. (`src/routes/admin/content-entries.routes.ts` is shared by T30.31/T30.32/T30.33 — all in lane L5 — which the original wording would have forbidden for no benefit.)
3. **PARTIAL — verified by dry run only.** Given `create-issues.mjs --m M30`, when it runs, then every bundle becomes an issue with the milestone, `type::task`, its area labels, effort, and the personas inferred from its text; re-running creates nothing new. The dry run reports **57 creates, 0 duplicates**, and skips #14–#20 and the nine ideas. The owner deferred the actual creation so other work can land first; it is carried by the "execute the 57 bundles" issue.
4. ✅ Given `lintTask`, then **no** bundle warns for a missing goal, acceptance criteria, definition of done or effort. All 57 parse clean.
5. **PARTIAL.** Given `scripts/worktree/new.sh 3 42`, worktree 3 exists with its own databases and its own Redis container, `npm test` inside it is green (341 files / 2514 tests), and it does not touch another worktree's data — the isolation self-test now runs during provisioning and fails it otherwise. What is **not** demonstrated is _two suites green simultaneously_: see § _Parallel execution policy_ rule 9. One worktree's suite is green; a second cannot start while it runs.
6. Given a worktree with unpushed commits, when `remove.sh` runs, then it refuses and says so.
7. Given the playbook skill, then it states the forbidden-file set, the push-but-never-merge rule, the rebase protocol, and the defect-escalation path — a session can start from it alone.
8. ✅ Given the lane measurement, then the chosen lane count is recorded in this document with the numbers behind it — § _Parallel execution policy_ rule 9. The answer is **3 worktrees for editing, 1 suite at a time**, with the prerequisite that unlocks more stated.
9. **DEFERRED** to the "execute the 57 bundles" issue, together with AC3 — `docs/ISSUES.md` cannot list the bundles until the bundles are created.
10. Given a bundle issue, then a reviewer can tick each AC from the issue alone — no need to open the breakdown to know what "done" means.

**Definition of Done (DoD):**

- [ ] All ACs verified (the coverage/disjointness checks are scripted, not eyeballed).
- [ ] Bundles appended to this document; issues created; `docs/ISSUES.md` regenerated.
- [ ] Two concurrent worktrees demonstrated green simultaneously.
- [ ] `.claude/skills/parallel-sessions/SKILL.md` written and referenced from `milestone-workflow`.
- [ ] Lane count decided and recorded with its measurement.
- [ ] Owner has reviewed the bundle map before any lane starts.
- [ ] Full green gate; no AI trace.

**Test notes:** the coverage and disjointness checks belong in a script (or a unit test over the bundle
map) so they can be re-run when the map changes. The worktree scripts are shell — test them by running
them, and record the transcript.

**Risks / edge cases:** disk and memory for N worktrees each with `node_modules` (link or use a shared
store); Postgres connection pressure from N worktrees × M workers (the T30.1 pool cap must account for
it); a lane assignment that looks disjoint but converges on a shared service file (the escalation rule is
the safety net); bundles cut too large silently become week-long tasks — cap at 10 endpoints and split
rather than stretch.

---

## The phase plan

| Phase | Scope                                              | Endpoints | Bundles | Parallelism                                                                 |
| ----- | -------------------------------------------------- | --------- | ------- | --------------------------------------------------------------------------- |
| **1** | infra, public storefront reads, cart (tier 0/1)    | 46        | 6       | 2 lanes — the pattern is being calibrated here                              |
| **2** | auth, account, member services, machine (tier 2/3) | 92        | 15      | 3 lanes — heavy shared middleware, most bundles carry `persona::security`   |
| **3** | back-office (tier 4)                               | 266       | 36      | **3 lanes** — 66% of the surface, mechanical CRUD, ideal for `describeCrud` |
| **4** | close-out                                          | —         | —       | serial, main session                                                        |

Phase 1 is deliberately small and serial-ish: it is where the scenario contract, the kit and the
estimates get calibrated against reality. Phase 3 is where the parallel investment pays off.

The cut lands at **57 bundles, not the ~45 estimated** before the surface was measured. Nothing was
padded: 404 endpoints under a 5–10 band, one resource per bundle and disjoint route-file ownership
leave no arrangement that reaches 45 without either over-sized bundles or bundles that mix unrelated
resources. The estimate was wrong; the work is the same size either way.

**Phase 4 (close-out)** — a serial perf sweep over the whole surface on the `large` profile; optimisation
of every `fail`/`warn` endpoint in the documented order (**index → N+1 → projection → ETag, cache last**);
a maximum of **three** optimisation cycles per endpoint before escalating to the owner; final
regeneration of the inventory, the graph and OpenAPI; the MCP wiring verified; and the API contract
declared frozen for M31.

---

<!-- BEGIN GENERATED BUNDLES -->

<!-- Generated by `npm run gen:bundles` from scripts/endpoint-inventory/bundle-map.ts.
     Do not hand-edit between the markers: `npm run gen:bundles -- --check` fails on drift,
     and the endpoint checklists are derived from the live OpenAPI document. -->

## Phases 1–3 — the bundles

**178 bundles · 1074 endpoints · 7 lanes.**
Every bundle inherits § _The bundle contract_ and § _Parallel execution policy_.

| Lane                    | Phase(s) | Bundles | Endpoints |
| ----------------------- | -------- | ------- | --------- |
| L1 public-read          | 1, 3     | 9       | 55        |
| L2 storefront-commerce  | 1, 2, 3  | 12      | 63        |
| L3 identity             | 2, 3     | 10      | 60        |
| L4 member-services      | 2, 3     | 8       | 38        |
| L5 content-back-office  | 3        | 23      | 149       |
| L6 commerce-back-office | 3        | 51      | 332       |
| L7 platform-back-office | 3        | 65      | 377       |

---

## Phase 1 bundles — 6 bundles, 52 endpoints

### T30.8 — Infrastructure, public config & reference data `effort:S` · deps: T30.6

**Goal / why:** The endpoints every other surface depends on: liveness, deep readiness, the public feature/branding config, the curated public settings and the country/province reference data. They are also the first bundle executed, so this is where the scenario contract and the QA kit get calibrated against a real, small surface.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 1 · lane L1 public-read · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/health/health.routes.ts` · `src/routes/settings/config.routes.ts` · `src/routes/settings/settings.routes.ts` · `src/routes/reference/reference.routes.ts` · `src/routes/auth/config.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /`
- [ ] `GET /config/`
- [ ] `GET /health`
- [ ] `GET /health/ready`
- [ ] `GET /metrics`
- [ ] `GET /auth/config`
- [ ] `GET /reference/countries`
- [ ] `GET /reference/countries/{code}/provinces`
- [ ] `GET /settings/`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. `GET /auth/config` describes the sign-in surface and carries NO secret — not the Google client secret, not the OTP pepper, not the CAPTCHA secret that lives in the same settings group — and the password rule it publishes is the one the server enforces, asserted by submitting a password that violates it.
2. `GET /health/ready` reports unhealthy — not 200 — when Postgres or Redis is unreachable, proved by pointing the probe at a closed port rather than by mocking the probe itself.
3. `GET /config/` reflects a feature flag flipped through `/admin/features/`, and never exposes a secret, a provider credential or an internal setting key that is not on the public allowlist.
4. `GET /settings/` returns logo values as `/media` URLs rather than raw asset ids, and an unknown or unpublished setting key is absent rather than `null`.
5. `GET /reference/countries/{code}/provinces` returns 404 for an unknown country code and the documented empty list for a country that genuinely has no subdivisions — the two cases are distinguishable.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L1 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.9 — Catalog: products, collections, brands & facets `effort:M` · deps: T30.6

**Goal / why:** The storefront's read path: filtering, sorting, pagination, faceting and per-slug detail across products, collections and brands. It is the highest-traffic surface in the product and the one where an N+1 or a missing index is most expensive.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 1 · lane L1 public-read · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/catalog/catalog.routes.ts` · `src/routes/catalog/catalog-collections.routes.ts` · `src/routes/catalog/catalog-suggest.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /catalog/brands`
- [ ] `GET /catalog/brands/{slug}`
- [ ] `GET /catalog/collections`
- [ ] `GET /catalog/collections/{slug}`
- [ ] `GET /catalog/facets`
- [ ] `GET /catalog/products`
- [ ] `GET /catalog/products/{slug}`
- [ ] `GET /catalog/products/{slug}/variant`
- [ ] `GET /catalog/suggest`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A filter combination that matches nothing returns 200 with an empty list and correct pagination metadata — never 404, never a 500 from an empty facet aggregation.
2. Facet counts agree with the list results for the same filter set: applying a facet value returns exactly the number of products the facet claimed.
3. Prices reflect the caller's currency and customer group (M29): the same product read as a guest and as a member of a price-list group returns the two documented prices, asserted against `EntryPrice` rows.
4. An unpublished or scheduled-in-the-future product is absent from every list and 404s on detail — no draft leaks through a facet, a collection membership or a sort order.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L1 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.10 — Public content reads: list, detail, page & URL resolution `effort:M` · deps: T30.6

**Goal / why:** The CMS read contract the storefront renders from — list, detail, composed page, breadcrumb, locale-aware URL resolution and the signed draft preview. The i18n rules from M28 live here and they are the ones most easily broken.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 1 · lane L1 public-read · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/content/content.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /content/{typeKey}`
- [ ] `GET /content/{typeKey}/{slug}`
- [ ] `GET /content/{typeKey}/{slug}/breadcrumb`
- [ ] `POST /content/{typeKey}/{slug}/depth`
- [ ] `GET /content/{typeKey}/{slug}/page`
- [ ] `GET /content/{typeKey}/{slug}/preview`
- [ ] `GET /content/{typeKey}/{slug}/related`
- [ ] `GET /content/{typeKey}/by-url/{urlEncode}`
- [ ] `GET /content/singletons/{key}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. `?locale=fa` returns the fa values with `Content-Language: fa`, and a locale with **no** translation returns the documented not-available response rather than silently falling back to the default locale (M28 T28.5 — the no-fallback rule).
2. `GET /content/{typeKey}/by-url/{urlEncode}` resolves the same entry as its slug route for every seeded locale, and an unknown url-key 404s.
3. `GET /content/{typeKey}/{slug}/preview` requires a valid, unexpired HMAC preview token: no token, a tampered token and an expired token each fail with the documented status, and a valid one returns the draft.
4. A published entry that references an unpublished entry renders with the reference omitted or nulled per contract — never a 500 and never a leaked draft title.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L1 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.11 — Public content satellites: specs, comparison, relations & gated albums `effort:M` · deps: T30.6

**Goal / why:** The read surfaces hanging off an entry: the spec sheet and its cached comparison matrix, reverse relations, the case and UGC form descriptors, and the lead-gated album download. The album gate is a security boundary, not a convenience.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 1 · lane L1 public-read · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/content/content.routes.ts` · `src/routes/content/album.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download`
- [ ] `POST /content/{typeKey}/{slug}/albums/{fieldKey}/lead`
- [ ] `GET /content/{typeKey}/{slug}/case-form`
- [ ] `GET /content/{typeKey}/{slug}/reverse/{relationKey}`
- [ ] `GET /content/{typeKey}/{slug}/specs`
- [ ] `GET /content/{typeKey}/{slug}/ugc-form`
- [ ] `GET /content/{typeKey}/specs/compare`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The spec sheet honours its ETag: a conditional request with the current `If-None-Match` returns 304, and editing a spec value changes the ETag (M15 T15.5).
2. `GET /content/{typeKey}/specs/compare` with an over-long id list is rejected at the documented bound rather than fanning out an unbounded query, and comparing entries on different spec forms returns the documented sparse matrix rather than erroring.
3. A gated album's public read strips asset ids and signed URLs for an unentitled caller, and `.../albums/{fieldKey}/{index}/download` refuses a grant that is expired, already used, or bound to a different IP — each with its own scenario (M18 T18.4/T18.5).
4. `POST .../albums/{fieldKey}/lead` is round-tripped: the `Lead` row and its single-use grant exist afterwards, and a repeated submission does not mint a second usable grant.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L1 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.12 — Cart: lines, gifting, reservation & coupon application `effort:L` · deps: T30.6

**Goal / why:** The guest-and-member cart: line management, the `cart_token` cookie, gift options, the 48-hour reservation on one-of-one stock, and multi-coupon application. Every response carries money, so every scenario is also a money assertion.

**Personas:** 🧪 QA · 🌐 API · 💰 Finance

**Current state:** Phase 1 · lane L2 storefront-commerce · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/cart/cart.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /cart/`
- [ ] `POST /cart/coupon`
- [ ] `DELETE /cart/coupon`
- [ ] `DELETE /cart/coupon/{code}`
- [ ] `POST /cart/gift`
- [ ] `POST /cart/lines`
- [ ] `PATCH /cart/lines/{lineKey}`
- [ ] `DELETE /cart/lines/{productId}`
- [ ] `POST /cart/reserve`
- [ ] `GET /cart/shipping-quote`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A guest cart identified only by `cart_token` cannot be read or mutated with another cart's token, and the cookie is issued with the documented `HttpOnly`/`SameSite`/`Secure` attributes.
2. Totals are recomputed from the persisted lines on every read: a scenario that changes a price behind the cart's back and re-reads it must show the new total, proving nothing is served from a stale materialised figure.
3. `POST /cart/reserve` on a one-of-one item already reserved by another cart is rejected with the documented conflict, and the loser leaves no `Reservation` row — asserted with two carts, not sequentially.
4. Applying two coupons whose rules conflict resolves per the documented multi-coupon precedence (M29 T29.12), and removing one by `{code}` leaves the other applied with correct totals.
5. VAT is derived from the resolved tax rules, not from a literal: the no-hardcode guard stays green and a cart read under a different tax zone returns a different tax component.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.13 — Media delivery, menus, taxonomies & search `effort:M` · deps: T30.6

**Goal / why:** The remaining public reads: asset and variant delivery, navigation menus, taxonomy term trees, unified full-text search, and the robots/sitemap/site SEO surfaces. All are cached or cacheable, so cache-header correctness is the theme.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 1 · lane L1 public-read · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/media/media.routes.ts` · `src/routes/menu/menus.routes.ts` · `src/routes/taxonomy/taxonomies.routes.ts` · `src/routes/search/search.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /media/{assetId}`
- [ ] `GET /media/{assetId}/{variant}`
- [ ] `GET /media/private/{token}`
- [ ] `GET /menus/`
- [ ] `GET /menus/{slug}`
- [ ] `GET /search/`
- [ ] `GET /taxonomies/{key}`
- [ ] `GET /taxonomies/{key}/terms/{slug}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. `GET /media/{assetId}/{variant}` returns 404 for an unknown variant name rather than falling back to the original, and sets the documented long-lived cache headers; the un-variant route agrees on content type.
2. Search ranks a title match above a body match for the same term, returns the documented snippet, and an empty or whitespace-only `q` is handled per contract rather than scanning the whole table.
3. A taxonomy term tree returns children in the persisted sort order, and `?locale=fa` returns translated term names with an untranslated term following the documented M28 rule.
4. `GET /seo/sitemap` excludes drafts, scheduled-future and unpublished entries, and `GET /seo/robots` reflects the current site settings rather than a build-time constant.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L1 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

---

## Phase 2 bundles — 15 bundles, 109 endpoints

### T30.14 — Sign-in: one-time codes, Google, password & the second factor `effort:L` · deps: T30.6

**Goal / why:** The front door and what happens just inside it: one-time codes, Google federation, password sign-in, the second factor composed on top of every one of them, token rotation, single and global logout, and `GET /auth/me`. Every scenario here is a security scenario, and since M34 T34.4b every password check runs through ONE path — so a check that drifts drifts for everybody at once.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 2 · lane L3 identity · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/auth/auth.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /auth/2fa`
- [ ] `POST /auth/2fa/webauthn/options`
- [ ] `POST /auth/google`
- [ ] `POST /auth/logout`
- [ ] `POST /auth/logout-all`
- [ ] `GET /auth/me`
- [ ] `POST /auth/otp/request`
- [ ] `POST /auth/otp/verify`
- [ ] `POST /auth/password`
- [ ] `POST /auth/refresh`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An OTP is single-use and time-bound: replaying a consumed code, using an expired one, and using another account's code each fail with the documented error and none of them issues a token.
2. Rate limiting and the soft per-account lockout both bite: the documented 429 after the request threshold, and `auth.login.locked` after the configured failed-attempt count, with a `LoginAttempt` row round-tripped for each attempt (M20 T20.2/T20.3).
3. A method the instance has turned off is refused AT its endpoint, not merely omitted from `GET /auth/config` — and both halves of the one-time-code flow are guarded, so a code issued while the method was on is not still spendable after it was turned off.
4. A user with 2FA enabled receives the challenge rather than a session from `/auth/otp/verify` and `/auth/google`, and `POST /auth/2fa` refuses a challenge token that belongs to a different login attempt.
5. No response on any of these ten endpoints contains `passwordHash`, `twoFactorSecret`, recovery codes or a raw token in the body, and error bodies do not distinguish 'no such account' from 'wrong code'.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.15 — Account security: TOTP, recovery codes & passkeys `effort:M` · deps: T30.6

**Goal / why:** Self-service second factors: TOTP setup/enable/disable, recovery-code regeneration, and WebAuthn registration and removal. The enrolment flows are where a half-completed state locks a customer out of their own account.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 2 · lane L3 identity · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/auth/me-security.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/security/2fa`
- [ ] `POST /me/security/2fa/disable`
- [ ] `POST /me/security/2fa/enable`
- [ ] `POST /me/security/2fa/recovery-codes/regenerate`
- [ ] `POST /me/security/2fa/setup`
- [ ] `GET /me/security/webauthn`
- [ ] `DELETE /me/security/webauthn/{id}`
- [ ] `POST /me/security/webauthn/register/options`
- [ ] `POST /me/security/webauthn/register/verify`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Setup does not enable: after `/2fa/setup` the account is still single-factor until `/2fa/enable` succeeds with a valid code, asserted against the `User` row.
2. Recovery codes are returned exactly once, stored hashed, single-use, and regeneration invalidates every previously issued code — each proved against `RecoveryCode` rows rather than the response body.
3. Disabling 2FA requires the documented re-authentication or step-up and, when the account's role policy mandates 2FA, is refused entirely (M20 T20.5).
4. Removing the last passkey while TOTP is off leaves the account with a usable factor per the documented policy rather than silently unauthenticatable, and `/webauthn/register/verify` rejects a challenge that was not issued to this session.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.16 — Account security: sessions, trusted devices, step-up & login history `effort:M` · deps: T30.6

**Goal / why:** What a customer can see and revoke: active sessions, remembered browsers, the step-up re-auth used before sensitive actions, and their own login history. Revocation must actually revoke, which only a round-trip proves.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 2 · lane L3 identity · 10 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` and 2 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/auth/me-security.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/security/activity`
- [ ] `GET /me/security/login-history`
- [ ] `GET /me/security/sessions`
- [ ] `DELETE /me/security/sessions/{id}`
- [ ] `POST /me/security/sessions/revoke-others`
- [ ] `POST /me/security/step-up`
- [ ] `POST /me/security/step-up/options`
- [ ] `GET /me/security/trusted-devices`
- [ ] `DELETE /me/security/trusted-devices/{id}`
- [ ] `POST /me/security/trusted-devices/revoke-all`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Revoking a session makes that session's token fail on the next request — asserted by using the revoked cookie, not by reading the session list back.
2. `POST /me/security/sessions/revoke-others` leaves the calling session alive and kills every other one; `revoke-all` on trusted devices forces a fresh second factor on the next login from that browser.
3. A user cannot revoke another user's session or trusted device by id: the two-actor scenario returns the documented 404/403 and leaves the victim's row intact.
4. Login history is scoped to the caller, paginated, and shows IP and user-agent per contract without exposing another account's attempts.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.17 — Profile, public profile & the member directory `effort:S` · deps: T30.6

**Goal / why:** The customer's own profile, the optional public profile they publish under a handle, and the public directory read of it. The boundary between the two — what is private and what the handle exposes — is the whole point.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 2 · lane L3 identity · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/profile.routes.ts` · `src/routes/account/preferences.routes.ts` · `src/routes/ugc/me-profile.routes.ts` · `src/routes/ugc/profiles.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /auth/verify-email/{token}`
- [ ] `GET /me/preferences`
- [ ] `PATCH /me/preferences`
- [ ] `GET /me/profile`
- [ ] `PATCH /me/profile`
- [ ] `GET /me/profile/public`
- [ ] `PUT /me/profile/public`
- [ ] `GET /profiles/{handle}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. `GET /profiles/{handle}` exposes only the fields the public profile declares: email, phone, addresses, order history and any moderation state are absent at every nesting depth.
2. Handle uniqueness is enforced and case-insensitive; claiming a taken handle returns the documented conflict and does not modify the caller's profile.
3. A profile hidden or moderated to private 404s on the public route while remaining readable by its owner at `/me/profile/public`.
4. EU profile validation still bites on `PATCH /me/profile` (phone format, country), with `details.fields` naming the offending field.
5. With either identifier change pending, `GET /me/profile` reports the CURRENT `email` and `phone` and carries the requested one beside it as `pendingEmail` / `pendingPhone` — never in the slot a client renders as the value that signs in (#1086).

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.18 — Address book `effort:S` · deps: T30.6

**Goal / why:** Customer address CRUD and the default-address flag — the input to shipping-zone resolution and to tax place-of-supply, so a wrong address is a wrong tax calculation.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 2 · lane L3 identity · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/address.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/addresses/`
- [ ] `POST /me/addresses/`
- [ ] `PATCH /me/addresses/{id}`
- [ ] `DELETE /me/addresses/{id}`
- [ ] `POST /me/addresses/{id}/default`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Setting an address default clears the previous default in the same transaction: after the call exactly one of the user's addresses is default, asserted over the rows.
2. User A cannot read, update or delete user B's address by id, and the failing call leaves B's row byte-identical.
3. Deleting an address referenced by a placed order does not corrupt that order's snapshot — the order still renders its original address after the deletion.
4. EU country/postcode validation rejects the documented bad combinations with `details.fields`, and a valid non-EU country behaves per contract.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.19 — Customer wallet & tax profile `effort:M` · deps: T30.6

**Goal / why:** Store credit as the customer sees it — wallet list, detail with history, top-up deposit and transfer — plus the VAT-id/tax profile that decides reverse charge. Both carry money; neither may create it.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 2 · lane L2 storefront-commerce · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/wallet/wallet.routes.ts` · `src/routes/account/tax-profile.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/tax-profile/`
- [ ] `PUT /me/tax-profile/`
- [ ] `GET /me/wallets/`
- [ ] `GET /me/wallets/{id}`
- [ ] `POST /me/wallets/{id}/deposits`
- [ ] `GET /me/wallets/{id}/entries`
- [ ] `GET /me/wallets/{id}/entries/{entryId}`
- [ ] `GET /me/wallets/{id}/summary`
- [ ] `POST /me/wallets/{id}/transfers`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Every wallet response is owner-scoped: user A reading, depositing to or transferring from user B's wallet id gets the documented 404 and leaves no ledger row.
2. A same-currency transfer conserves value (the two ledger legs sum to zero) and a cross-currency transfer records the exchange rate and fee on both legs — asserted against `WalletLedgerEntry` rows, not the response.
3. A repeated deposit confirmation credits the wallet exactly once (idempotency key `deposit:<id>`), and a failed or cancelled intent never credits.
4. ⚠️ This bundle overlaps the wallet concurrency defect tracked as **#119**. Any overdraw scenario written here must be linked to that issue and skipped rather than weakened if it is still open.
5. Setting a VAT id via `PUT /me/tax-profile/` does not itself grant reverse charge — confirmation is an admin action (T30.45) — and the round-trip proves the unconfirmed state persisted.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.20 — Checkout, payment methods & shipping offers `effort:L` · deps: T30.6

**Goal / why:** Cart to order: the shipping offers a cart qualifies for, the payment methods available for its currency, order creation, the gateway hand-off, and the offline/bank-transfer path with its receipt. The single most consequential write in the product.

**Personas:** 🧪 QA · 🌐 API · 💰 Finance

**Current state:** Phase 2 · lane L2 storefront-commerce · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/checkout/checkout.routes.ts` · `src/routes/shipping/shipping.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /checkout/`
- [ ] `POST /checkout/{orderId}/offline-payment`
- [ ] `POST /checkout/{orderId}/offline-payment/receipt`
- [ ] `POST /checkout/{orderId}/offline-payment/receipt/upload`
- [ ] `POST /checkout/{orderId}/pay`
- [ ] `POST /checkout/pay-link`
- [ ] `GET /checkout/payment-methods`
- [ ] `POST /checkout/preview`
- [ ] `GET /checkout/return/{providerKey}`
- [ ] `GET /shipping/offers`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Checkout snapshots its rules: after the order exists, changing tax rates, sale rules, prices or shipping rates leaves the order's `rulesSnapshot` and totals unchanged (M29 T29.14).
2. A double-submitted checkout produces exactly one order — asserted by counting `Order` rows for the cart, not by comparing two 200s.
3. Partial wallet coverage charges the gateway `total − walletApplied`, and full coverage creates no payment intent and lands the order in the paid state directly.
4. `POST /checkout/{orderId}/offline-payment/receipt` refuses with no proof, refuses an asset id that does not exist, and on success moves the transaction to `CLAIMED` with an order event round-tripped.
5. A guest checkout cannot read or pay another guest's order id, and shipping offers exclude methods whose zone does not match the cart's address.
6. `POST /checkout/pay-link` (M39 T39.5a) is the only PUBLIC bearer capability against money in the codebase. Every refusal must be the SAME refusal — a wrong token, an expired one, a revoked one and one whose amount has moved are indistinguishable in status, body and timing, because 404-for-missing and 410-for-expired together tell an enumerator which orders exist.
7. Its response is a deliberate disclosure decision, asserted against the declared schema: an order number and an amount, and no address, no line detail and no email — anybody who obtains the URL sees it.
8. It confers no session and sets no cookie, asserted on the response headers: paying is the only thing the token can do.
9. It is rate-limited hard, because an unbounded endpoint that takes a bearer token for money is a guessing machine.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.21 — Customer orders, invoices, cancellation & lookup `effort:M` · deps: T30.6

**Goal / why:** What a customer can do with an order after paying: read it, download its invoice data, cancel it while the workflow still allows, exercise the 14-day EU withdrawal, and look one up as a guest.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 2 · lane L2 storefront-commerce · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/order/order.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/orders/`
- [ ] `GET /me/orders/{id}`
- [ ] `POST /me/orders/{id}/cancel`
- [ ] `GET /me/orders/{id}/invoice`
- [ ] `POST /me/orders/{id}/reorder`
- [ ] `POST /me/orders/{id}/withdraw`
- [ ] `GET /me/orders/counts`
- [ ] `POST /orders/lookup`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Cancellation is guarded by the order workflow: a cancellable state succeeds and round-trips an `OrderEvent`; a shipped or delivered order is refused with the documented error and no state change.
2. The 14-day withdrawal window is enforced against the order's own timestamps — inside the window succeeds, one day outside is refused — with no reliance on the current wall clock beyond the test's own control.
3. `POST /orders/lookup` requires the documented order-number-plus-email pair, is rate-limited, and does not confirm the existence of an order for a mismatched email (no enumeration oracle).
4. Invoice data reproduces the order's snapshot figures exactly, including tax components and currency, and a customer cannot fetch another customer's invoice by id.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.22 — Signed machine webhooks `effort:S` · deps: T30.6

**Goal / why:** The inbound machine surfaces — Stripe, the generic payment provider, the carrier, notification delivery receipts, and a messenger's updates for a bot. Their scenario class is the proof a caller that is not a person brings, and replay safety, which shares nothing with any other bundle.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 2 · lane L2 storefront-commerce · 6 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` and 1 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/webhooks/carrier.routes.ts` · `src/routes/webhooks/payment.routes.ts` · `src/routes/webhooks/stripe.routes.ts` · `src/routes/webhooks/notification.routes.ts` · `src/routes/webhooks/chat-bots.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /webhooks/carrier/{providerKey}`
- [ ] `POST /webhooks/chat/{channelId}`
- [ ] `POST /webhooks/chat/{channelId}/{proof}`
- [ ] `POST /webhooks/notifications/{providerKey}`
- [ ] `POST /webhooks/payment/{providerKey}`
- [ ] `POST /webhooks/stripe`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Every route verifies its signature over the **raw** body: a valid signature over modified content fails, and verification is constant-time.
2. An unknown provider key returns 404 and a missing webhook secret returns 503 — the two are distinguishable and neither leaks whether the payload was well-formed.
3. Redelivery is idempotent: the same event twice produces one state change, one ledger entry and one notification, asserted over the rows.
4. A verified event for an unknown reference is accepted (202) and does nothing — an unrelated provider's traffic cannot 500 the endpoint.
5. The notification receipt callback answers **byte-identically** for a known and an unknown attempt — status, headers and body — asserted as a comparison between two responses rather than as two separate expectations, so a later change adding a reason to one of them reopens the oracle and fails.
6. A receipt arriving before its attempt commits is PARKED and applied by the sweep, reaching the same state the in-order case reaches; one still unplaceable after 24 hours is terminal and visible rather than retried forever.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.23 — Customer cases: lifecycle & tracking `effort:M` · deps: T30.6

**Goal / why:** The customer side of the case CRM: create, read, edit and submit a case, plus the public tracking lookup. Case status is configured per content type, so the status transitions are data, not code.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 2 · lane L4 member-services · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/case/me-cases.routes.ts` · `src/routes/case/cases.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /cases/track`
- [ ] `GET /me/cases/`
- [ ] `POST /me/cases/`
- [ ] `GET /me/cases/{id}`
- [ ] `PATCH /me/cases/{id}`
- [ ] `POST /me/cases/{id}/submit`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Editing is allowed only in the documented pre-submission statuses; a submitted case refuses `PATCH` and keeps its persisted values.
2. Submission is a one-way transition that round-trips a status change and the configured notification, and a second submission is rejected rather than re-firing it.
3. A case list is scoped to the caller; user A requesting user B's case id gets the documented 404 with no field of B's case in the body.
4. `POST /cases/track` reveals only the tracking fields the contract allows for an unauthenticated caller, and a wrong reference is indistinguishable from a non-existent one.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L4 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.24 — Case documents: upload, signed download & removal `effort:M` · deps: T30.6

**Goal / why:** Customer document handling on a case — the hardened upload, the short-lived download token, the streamed download and deletion. These are identity documents; the access boundary is the feature.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 2 · lane L4 member-services · 5 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` and 1 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/case/me-cases.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/cases/{id}/documents`
- [ ] `POST /me/cases/{id}/documents`
- [ ] `DELETE /me/cases/{id}/documents/{docId}`
- [ ] `GET /me/cases/{id}/documents/{docId}/download`
- [ ] `POST /me/cases/{id}/documents/{docId}/download-token`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The MIME allowlist and size cap are enforced on content, not on the declared extension: a renamed executable is rejected and no `Asset` row survives the attempt.
2. A download token is short-lived, single-use and bound to the case and the caller — reuse, expiry and use by another user each fail with the documented status.
3. Deleting a document removes it from the case listing and revokes any outstanding token for it; a document already reviewed by an admin follows the documented rule rather than vanishing silently.
4. No response exposes a raw storage key or a pre-signed provider URL that outlives the token's lifetime.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L4 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.25 — Member dashboard, feed, notifications & saved articles `effort:M` · deps: T30.6

**Goal / why:** The logged-in member's home: the aggregate dashboard, the in-app notification feed and its read-marking, saved articles, and the profile-completion percentage that drives the onboarding prompt.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 2 · lane L4 member-services · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/me-dashboard.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/dashboard`
- [ ] `GET /me/notifications`
- [ ] `POST /me/notifications/read`
- [ ] `GET /me/profile-completion`
- [ ] `GET /me/saved-articles`
- [ ] `POST /me/saved-articles`
- [ ] `DELETE /me/saved-articles/{entryId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Marking notifications read is idempotent and scoped: re-posting the same ids changes nothing further, and another user's notification id is ignored rather than marked.
2. Saving an article twice does not create a second row, and deleting a saved article that was never saved returns the documented status without a 500.
3. The dashboard aggregate reflects the caller's own cases, orders and notifications only — a second seeded user's data appears nowhere in the payload.
4. Profile completion is computed from the persisted profile: filling a field and re-reading moves the percentage, so the figure is derived rather than stored stale.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L4 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.26 — Public UGC: comments, reviews & attachments `effort:M` · deps: T30.6

**Goal / why:** Reading and posting comments and reviews against an entry, plus the attachment upload that rides with them. User-submitted content on a public surface — so moderation state and sanitisation are the load-bearing scenarios.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 2 · lane L4 member-services · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/ugc/ugc-content.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /content/{typeKey}/{slug}/comments`
- [ ] `POST /content/{typeKey}/{slug}/comments`
- [ ] `GET /content/{typeKey}/{slug}/reviews`
- [ ] `POST /content/{typeKey}/{slug}/reviews`
- [ ] `POST /content/{typeKey}/{slug}/ugc-attachment`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A pending, rejected or private item is absent from the public listing while remaining visible to its author per contract, asserted with two actors.
2. Submitted HTML is stored and returned sanitised: a script payload round-trips as inert content, and the stored row is checked, not just the response.
3. Review posting honours the documented one-per-entry-per-user rule, and posting to an entry whose content type has UGC disabled returns the documented 404/403.
4. Attachment upload enforces the MIME allowlist and size cap and links the asset to the item it was uploaded for — an orphaned upload cannot be attached to someone else's item.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L4 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.27 — My UGC, reactions & abuse reports `effort:S` · deps: T30.6

**Goal / why:** What an author can do with their own submissions, plus the two lightweight public actions — reacting and reporting. Both actions are cheap to spam, so idempotency and rate limiting carry the bundle.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 2 · lane L4 member-services · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/ugc/me-ugc.routes.ts` · `src/routes/ugc/ugc-actions.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/ugc/`
- [ ] `PATCH /me/ugc/{id}`
- [ ] `DELETE /me/ugc/{id}`
- [ ] `POST /ugc/{id}/react`
- [ ] `POST /ugc/{id}/report`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Reacting twice with the same reaction is idempotent and switching reactions replaces rather than accumulates — asserted over the reaction rows.
2. Reporting the same item twice by the same user does not create a second report, and the reporter's identity is never exposed on any public read.
3. Editing an item after moderation follows the documented rule (re-queue or refuse) rather than silently republishing approved content with new text.
4. User A cannot edit or delete user B's UGC item by id; the failed call leaves B's row and its moderation state unchanged.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L4 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.28 — Public forms & newsletter subscription `effort:M` · deps: T30.6

**Goal / why:** The lead-capture surfaces: the dynamic form descriptor, submission with file uploads, and double opt-in newsletter subscribe/confirm/unsubscribe. Both are unauthenticated writes, which makes them the most-abused endpoints in the product.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 2 · lane L4 member-services · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/form/forms.routes.ts` · `src/modules/engagement/newsletter/routes/newsletter.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /forms/{slug}`
- [ ] `POST /forms/{slug}/submissions`
- [ ] `POST /forms/{slug}/upload/{fieldKey}`
- [ ] `GET /newsletter/confirm/{token}`
- [ ] `POST /newsletter/subscribe`
- [ ] `GET /newsletter/unsubscribe/{token}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The form validation engine's rules are enforced server-side for every field type in the seeded form, each failure naming its field in `details.fields` — a client-only rule is not a rule.
2. A submission round-trips a `Submission` row with its field values and any uploaded asset linked, and the acknowledgement notification fires exactly once.
3. Newsletter confirmation and unsubscribe tokens are single-use and expiring; a replayed confirm does not resubscribe an unsubscribed address, which is a GDPR requirement rather than a nicety.
4. Subscribing an already-subscribed address does not leak that fact and does not create a second row.
5. Both surfaces are rate-limited with the documented 429 envelope, and an upload to `{fieldKey}` of a form that has no such field is rejected before the file is stored.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L4 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

---

## Phase 3 bundles — 157 bundles, 913 endpoints

### T30.29 — Admin content fields `effort:S` · deps: T30.6

**Goal / why:** The field catalogue every content type draws from: CRUD plus deactivation. A field's type and config decide what the validation engine will accept forever after, so the config validation is the bundle.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/content-fields.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/content-fields/`
- [ ] `POST /admin/content-fields/`
- [ ] `GET /admin/content-fields/{id}`
- [ ] `PATCH /admin/content-fields/{id}`
- [ ] `DELETE /admin/content-fields/{id}`
- [ ] `POST /admin/content-fields/{id}/deactivate`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Each field type rejects a config that is invalid for it (an enum with no options, a number with min above max) with `details.fields`, and accepts the documented valid shape.
2. Deactivating a field in use by a content type follows the documented rule and leaves existing entry values readable rather than orphaning them.
3. Changing a field's key or type after it holds data is refused or migrated per contract — never silently applied, which would strand every stored value.
4. Only `content:manage` may write; an admin with a different capability gets 403 and the row is unchanged.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.30 — Admin content types & field attachment `effort:M` · deps: T30.6

**Goal / why:** Content types and the fields attached to them, including ordering. This is the schema the whole CMS reads through, so an attachment or reorder that half-applies corrupts every entry of that type.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/content-types.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/content-types/`
- [ ] `POST /admin/content-types/`
- [ ] `GET /admin/content-types/{id}`
- [ ] `PATCH /admin/content-types/{id}`
- [ ] `POST /admin/content-types/{id}/fields`
- [ ] `DELETE /admin/content-types/{id}/fields/{fieldId}`
- [ ] `PATCH /admin/content-types/{id}/fields/reorder`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Attaching a field twice is rejected, and detaching one that holds entry values follows the documented rule rather than leaving unreadable JSON behind.
2. Reorder is atomic and total: a request naming a subset or an unknown field id is rejected, and after a valid reorder the persisted positions are contiguous.
3. A type's `kind` and `searchable` flags round-trip and take effect — flipping `searchable` changes whether its entries appear in `GET /search/`.
4. Deleting or renaming a type key that public routes resolve by is refused or cascaded per contract, proved by reading the public route afterwards.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.31 — Admin entries: CRUD, publishing, scheduling & preview `effort:L` · deps: T30.6

**Goal / why:** The editorial core: create, list, read, edit, delete, publish, unpublish, schedule, mint a preview token and read the effective document. Publication state is what the entire public surface keys off.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/content-entries.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/entries/`
- [ ] `POST /admin/entries/`
- [ ] `GET /admin/entries/{id}`
- [ ] `PATCH /admin/entries/{id}`
- [ ] `DELETE /admin/entries/{id}`
- [ ] `GET /admin/entries/{id}/effective`
- [ ] `POST /admin/entries/{id}/publish`
- [ ] `PATCH /admin/entries/{id}/schedule`
- [ ] `GET /admin/entries/{id}/translation-coverage`
- [ ] `POST /admin/entries/{id}/unpublish`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Publishing makes the entry appear on its public route and unpublishing removes it — asserted through the public endpoint, not the admin one.
2. A scheduled publish does not take effect before its time and does after the worker sweep, with the entry invisible publicly in between (M16 T16.3).
3. Field values are validated against the type's field configuration on both create and update, with `details.fields` naming the offending field.
4. A minted preview token opens exactly one entry's draft, expires, and cannot be replayed against a different entry id.
5. Deleting an entry that other entries reference follows the documented rule (refuse or null the reference) and never leaves a public read 500ing.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.32 — Admin entries: blocks, incoming references & version history `effort:M` · deps: T30.6

**Goal / why:** Page composition and its history: block add/edit/remove/reorder, the incoming-reference view that protects deletions, and the version list, read and rollback.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/content-entry-blocks.routes.ts` · `src/routes/admin/content-entries.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/entries/{id}/blocks`
- [ ] `PATCH /admin/entries/{id}/blocks/{blockId}`
- [ ] `DELETE /admin/entries/{id}/blocks/{blockId}`
- [ ] `PATCH /admin/entries/{id}/blocks/reorder`
- [ ] `GET /admin/entries/{id}/references/incoming`
- [ ] `GET /admin/entries/{id}/versions`
- [ ] `GET /admin/entries/{id}/versions/{versionId}`
- [ ] `POST /admin/entries/{id}/versions/{versionId}/rollback`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Every write to an entry creates exactly one version, and rollback restores the referenced version's field values byte-for-byte while itself creating a new version (M16 T16.2).
2. Block reorder is atomic and rejects a payload that omits or invents a block id; after a valid reorder the positions are contiguous.
3. The incoming-reference list is complete — an entry referencing this one through a block, a relation field and a taxonomy term all appear — because a partial list makes deletion unsafe.
4. A block referencing a deleted entry renders per the documented rule on the public page rather than 500ing.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.33 — Admin entries: prices, specs, terms & translations `effort:L` · deps: T30.6

**Goal / why:** Everything hung off an entry that another subsystem owns: per-currency prices, the spec sheet values, taxonomy term assignment, and the translation sisterhood (create, link, unlink, list).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/entry-prices.routes.ts` · `src/routes/admin/content-entries.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/entries/{id}/prices`
- [ ] `PUT /admin/entries/{id}/prices`
- [ ] `DELETE /admin/entries/{id}/prices/{priceId}`
- [ ] `GET /admin/entries/{id}/specs`
- [ ] `PUT /admin/entries/{id}/specs`
- [ ] `PUT /admin/entries/{id}/terms`
- [ ] `GET /admin/entries/{id}/translations`
- [ ] `POST /admin/entries/{id}/translations`
- [ ] `POST /admin/entries/{id}/translations/link`
- [ ] `DELETE /admin/entries/{id}/translations/link`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A price in an unknown or disabled currency is rejected, and setting a price is reflected by the public catalog read in that currency.
2. Spec values are validated against the resolved spec form: a value outside an enum or a numeric range is rejected with the offending key named, and a per-entry disabled key is honoured.
3. Linking two entries as translations is symmetric and idempotent, unlinking removes both directions, and an entry cannot be linked to a second entry in the same locale (M28 T28.3/T28.4).
4. Assigning terms replaces rather than appends per contract, and a term from a taxonomy the type does not allow is rejected.
5. Publishing a translation whose default-locale sibling is missing fires `content.published.missing_default_locale` exactly once (M28 T28.11).

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.34 — Admin taxonomies & terms `effort:M` · deps: T30.6

**Goal / why:** Taxonomy CRUD plus the term tree beneath it: create, edit, delete, reorder and per-locale term translations. The tree is recursive, which is where the interesting failures live.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/taxonomies.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/taxonomies/`
- [ ] `POST /admin/taxonomies/`
- [ ] `GET /admin/taxonomies/{id}`
- [ ] `PATCH /admin/taxonomies/{id}`
- [ ] `DELETE /admin/taxonomies/{id}`
- [ ] `POST /admin/taxonomies/{id}/terms`
- [ ] `PATCH /admin/taxonomies/{id}/terms/{termId}`
- [ ] `DELETE /admin/taxonomies/{id}/terms/{termId}`
- [ ] `PUT /admin/taxonomies/{id}/terms/{termId}/translations/{locale}`
- [ ] `PATCH /admin/taxonomies/{id}/terms/reorder`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A term cannot be made its own ancestor: a cycle-forming parent change is rejected and the tree is unchanged.
2. Deleting a term with children follows the documented rule (refuse, cascade or reparent) and leaves no orphan rows pointing at a missing parent.
3. Reorder is scoped to one parent's children and is atomic; the public term tree reflects the new order immediately.
4. A term translation round-trips and the public taxonomy read returns it for `?locale=fa`, with the untranslated case following the documented M28 rule.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.35 — Admin spec forms `effort:S` · deps: T30.6

**Goal / why:** The spec-form container: CRUD, attachment to content types, and the form-level translation. A form in use by entries cannot be changed carelessly, which is the bundle's theme.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/spec-forms.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/spec-forms/`
- [ ] `POST /admin/spec-forms/`
- [ ] `GET /admin/spec-forms/{id}`
- [ ] `PATCH /admin/spec-forms/{id}`
- [ ] `DELETE /admin/spec-forms/{id}`
- [ ] `PUT /admin/spec-forms/{id}/translations/{locale}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Deleting a spec form attached to a content type with entries holding values is refused or cascaded per contract — never leaving values that resolve to no key.
2. The `specs:manage` capability is required for every write; an admin without it gets 403 with the row unchanged.
3. A form-level translation round-trips and appears in the public spec sheet under `?locale=fa`.
4. Attaching the same form to a type twice is idempotent or rejected per contract rather than creating a duplicate attachment.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.36 — Admin spec groups & keys `effort:L` · deps: T30.6

**Goal / why:** The spec form's contents: groups, keys, their ordering and their per-locale labels. Ten endpoints of deeply nested resources, which makes the wrong-parent scenarios the ones that matter.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/spec-forms.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/spec-forms/{id}/groups`
- [ ] `PATCH /admin/spec-forms/{id}/groups/{groupId}`
- [ ] `DELETE /admin/spec-forms/{id}/groups/{groupId}`
- [ ] `POST /admin/spec-forms/{id}/groups/{groupId}/keys`
- [ ] `PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}`
- [ ] `DELETE /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}`
- [ ] `PUT /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}/translations/{locale}`
- [ ] `PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/reorder`
- [ ] `PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale}`
- [ ] `PATCH /admin/spec-forms/{id}/groups/reorder`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A group id belonging to a different form, and a key id belonging to a different group, each 404 rather than operating on the wrong row — asserted with two seeded forms.
2. Changing a key's type or option set after entries hold values is validated against those values or refused per contract, never silently invalidating stored data.
3. Group and key reorder are each atomic within their parent, and the public spec sheet renders in the new order with its ETag changed.
4. Key and option labels translate per locale and appear in both the spec sheet and the comparison matrix (M28 T28.7).

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.37 — Admin media library & editor uploads `effort:M` · deps: T30.6

**Goal / why:** Asset upload, listing, detail, deletion and the rich-text editor's inline upload. Multipart, image processing and object storage — the endpoints least like the rest of the surface.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/media.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/media/`
- [ ] `POST /admin/media/`
- [ ] `GET /admin/media/{id}`
- [ ] `DELETE /admin/media/{id}`
- [ ] `PUT /admin/media/{id}/focal-point`
- [ ] `PUT /admin/media/{id}/poster`
- [ ] `POST /admin/media/{id}/private-link`
- [ ] `GET /admin/media/{id}/usages`
- [ ] `POST /admin/media/editor`
- [ ] `GET /admin/media/orphans`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Upload derives the WebP and sized variants and round-trips an `Asset` row with them recorded; a corrupt or truncated image is rejected without leaving a partial row.
2. The MIME allowlist is enforced on content rather than on the declared type or extension, and the configured size cap returns the documented error rather than a generic 500.
3. Deleting an asset still referenced by an entry field or an album follows the documented rule and never leaves a public page rendering a broken variant URL.
4. No response exposes bucket credentials, an internal storage path or a pre-signed URL beyond its documented lifetime.
5. The orphan report (M56 T56.4, #212) does not report an asset referenced by ANY of the six inbound relations — one case per kind — nor one referenced only from a content entry's JSON, which is not a foreign key at all and is the same rule the delete guard reads.
6. The set of references is derived from `schema.prisma` and fails naming a seventh, and a separate case asserts every declared relation actually reaches the query — a relation in the list and absent from the `where` would be caught by neither the schema guard nor a behavioural case.
7. An asset created inside the grace period is absent: an upload whose form is still open is not dead weight, and the window moves with `orphan_asset_grace_days`.
8. The response says WHICH orphan it means — asset rows, not storage objects with no asset row — because the transfer engine deliberately writes files that have neither.
9. No storage key and no URL appear in the response, asserted on the bytes: a report that counts private files must not become a way to fetch them.
10. The surface offers no way to act on it — POST, PATCH and DELETE are not routes — and reading it removes nothing.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.38 — Admin menus & menu items `effort:M` · deps: T30.6

**Goal / why:** Navigation management: menu CRUD plus nested items with icons and ordering, feeding the cached public `GET /menus/{slug}`.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/menus.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/menus/`
- [ ] `POST /admin/menus/`
- [ ] `GET /admin/menus/{id}`
- [ ] `PATCH /admin/menus/{id}`
- [ ] `DELETE /admin/menus/{id}`
- [ ] `POST /admin/menus/{id}/items`
- [ ] `PATCH /admin/menus/{id}/items/{itemId}`
- [ ] `DELETE /admin/menus/{id}/items/{itemId}`
- [ ] `PATCH /admin/menus/{id}/items/reorder`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An item cannot become its own ancestor and cannot be moved under an item of a different menu; both are rejected with the tree unchanged.
2. Reorder is atomic within a parent, and the public menu read reflects the change — proving the menu cache is busted on write.
3. An item pointing at an unpublished or deleted entry renders per the documented rule on the public read rather than 404ing the whole menu.
4. Deleting a menu removes its items and does not leave the public route serving a stale cached copy.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.39 — Admin cases CRM & document review `effort:M` · deps: T30.6

**Goal / why:** The staff side of cases: the queue, detail, assignment, status transitions and document review with signed download. Staff see customer identity documents, so capability scoping is the security boundary.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 8 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/`, 1 reached only from elsewhere in the suite and 2 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/cases.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/cases/`
- [ ] `GET /admin/cases/{id}`
- [ ] `POST /admin/cases/{id}/assign`
- [ ] `GET /admin/cases/{id}/documents/{docId}/download`
- [ ] `POST /admin/cases/{id}/documents/{docId}/download-token`
- [ ] `PATCH /admin/cases/{id}/documents/{docId}/review`
- [ ] `PATCH /admin/cases/{id}/status`
- [ ] `GET /admin/cases/documents`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. `cases:manage` is required for every endpoint; an admin without it gets 403 and no assignment, status change or document view occurs.
2. Status transitions follow the content type's configured status list — an unconfigured status is rejected — and each accepted transition round-trips a case event and its notification.
3. Assignment round-trips and re-assignment does not lose the previous assignee's history.
4. An admin download token is bound to the admin and the document, expires, and appears in the audit log; a document from another case 404s.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.40 — Admin UGC & profile moderation `effort:M` · deps: T30.6

**Goal / why:** The moderation queue: listing, detail, approve/reject, marking private, staff replies and public-profile moderation. Every action here changes what the public can see, so each needs a public-surface assertion.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/ugc.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/ugc/`
- [ ] `GET /admin/ugc/{id}`
- [ ] `PATCH /admin/ugc/{id}/moderate`
- [ ] `PATCH /admin/ugc/{id}/private`
- [ ] `POST /admin/ugc/{id}/reply`
- [ ] `GET /admin/ugc/profiles`
- [ ] `PATCH /admin/ugc/profiles/{userId}/moderate`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Approving an item makes it appear on the public read and rejecting removes it — each asserted through the public endpoint, not the moderation one.
2. A staff reply is attributed as staff and is visible publicly per contract without exposing the replying admin's email or internal id.
3. Moderating a profile to private 404s `GET /profiles/{handle}` while leaving the owner's own read working.
4. Every moderation action writes an audit entry naming the acting admin, the item and the decision.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.41 — Admin shipping zones & rates `effort:M` · deps: T30.6

**Goal / why:** Geographic zones and the rate table resolved against them, including subdivision zones and per-rate currency and tax class (M29 T29.21).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/shipping.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/shipping/rates`
- [ ] `POST /admin/shipping/rates`
- [ ] `GET /admin/shipping/rates/{id}`
- [ ] `PATCH /admin/shipping/rates/{id}`
- [ ] `DELETE /admin/shipping/rates/{id}`
- [ ] `GET /admin/shipping/zones`
- [ ] `POST /admin/shipping/zones`
- [ ] `GET /admin/shipping/zones/{id}`
- [ ] `PATCH /admin/shipping/zones/{id}`
- [ ] `DELETE /admin/shipping/zones/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Zone resolution is deterministic when zones overlap: the documented precedence wins, proved by a cart address matching two zones.
2. A rate in a currency with no exchange rate, or referencing an unknown tax class, is rejected at write time rather than at checkout.
3. Deleting a zone still referenced by a rate is refused or cascaded per contract, and never leaves `GET /shipping/offers` 500ing.
4. Changing a rate does not alter any already-placed order's shipping total — asserted against the order snapshot.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.42 — Admin shipping carriers & methods `effort:M` · deps: T30.6

**Goal / why:** Carrier configuration behind the provider seam and the shipping methods customers choose from, including per-method checkout fields.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/shipping.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/shipping/carriers`
- [ ] `POST /admin/shipping/carriers`
- [ ] `GET /admin/shipping/carriers/{id}`
- [ ] `PATCH /admin/shipping/carriers/{id}`
- [ ] `DELETE /admin/shipping/carriers/{id}`
- [ ] `GET /admin/shipping/methods`
- [ ] `POST /admin/shipping/methods`
- [ ] `GET /admin/shipping/methods/{id}`
- [ ] `PATCH /admin/shipping/methods/{id}`
- [ ] `DELETE /admin/shipping/methods/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Carrier credentials are write-only: they round-trip as encrypted storage and are returned masked to field names, never as values (M29 T29.23).
2. An unknown carrier provider key is rejected with the documented 422 at write time.
3. Disabling a method removes it from `GET /shipping/offers` without affecting orders already placed with it.
4. Per-method checkout fields declared here are enforced by checkout: omitting a required one fails checkout with the field named.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.43 — Delivery windows & slots `effort:M` · deps: T30.6

**Goal / why:** Delivery windows and the bookable slots inside them (M29 T29.22) — a fixed-capacity resource, which is the same shape as the wallet defect in #119.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/shipping.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/shipping/descriptors`
- [ ] `GET /admin/shipping/methods/{methodId}/availability`
- [ ] `GET /admin/shipping/methods/{methodId}/slots`
- [ ] `POST /admin/shipping/methods/{methodId}/slots`
- [ ] `GET /admin/shipping/methods/{methodId}/window`
- [ ] `PUT /admin/shipping/methods/{methodId}/window`
- [ ] `DELETE /admin/shipping/methods/{methodId}/window`
- [ ] `PATCH /admin/shipping/slots/{slotId}`
- [ ] `DELETE /admin/shipping/slots/{slotId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. ⚠️ Slot capacity is a scarce resource booked by a read-then-write. Two concurrent bookings of the last slot must leave exactly one booking; if the guard does not hold, open a `type::bug` issue linked to **#119** rather than weakening the scenario.
2. Reducing a slot's capacity below its existing bookings is refused or handled per contract, never silently overbooking.
3. Deleting a window with future bookings follows the documented rule and leaves those orders' delivery data intact.
4. A slot id belonging to a different method 404s rather than being edited.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.44 — Tax classes, zones, rates & the resolver `effort:L` · deps: T30.6

**Goal / why:** The tax configuration the whole commerce engine computes from: classes, jurisdiction zones, effective-dated rates and the resolver that explains which rate applies and why.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/tax.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/tax/classes`
- [ ] `POST /admin/tax/classes`
- [ ] `PATCH /admin/tax/classes/{id}`
- [ ] `GET /admin/tax/rates`
- [ ] `POST /admin/tax/rates`
- [ ] `PATCH /admin/tax/rates/{id}`
- [ ] `GET /admin/tax/resolve`
- [ ] `GET /admin/tax/zones`
- [ ] `POST /admin/tax/zones`
- [ ] `PATCH /admin/tax/zones/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Effective dating is honoured: two rates for one class/zone with adjacent windows resolve to the right one on either side of the boundary, and overlapping windows are rejected at write time.
2. `GET /admin/tax/resolve` returns the same rate and treatment the checkout engine would apply for the same inputs — the two must not be able to disagree.
3. Deleting or editing a rate leaves every already-placed order's `taxBreakdown` unchanged, asserted against the snapshot.
4. Reverse-charge and zero-rated treatments surface with their documented reason code rather than as a plain zero rate.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.45 — Customer tax profiles, VAT validation & commerce reports `effort:M` · deps: T30.6

**Goal / why:** Per-customer tax status — the VAT id, its validation and its confirmation — and the tax and sales reports computed from order snapshots (M29 T29.19).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/customer-tax.routes.ts` · `src/routes/admin/reports.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/reports/`
- [ ] `GET /admin/reports/{key}`
- [ ] `POST /admin/reports/{key}/export`
- [ ] `GET /admin/reports/runs/{id}`
- [ ] `GET /admin/tax/customers/{userId}/tax-profile`
- [ ] `PUT /admin/tax/customers/{userId}/tax-profile`
- [ ] `POST /admin/tax/customers/{userId}/vat-id/confirm`
- [ ] `POST /admin/tax/vat-id/validate`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Confirming a VAT id is what enables reverse charge: an unconfirmed id does not, and the difference is proved by a checkout on either side of the confirmation.
2. Reports are computed from `Order.taxBreakdown` and `rulesSnapshot`, never from live rules: changing a tax rate does not change a historical report's figures.
3. The CSV branch is an EXPORT since M43 T43.3d — no report-specific renderer exists anywhere — so it returns the file with the documented content type (never a JSON-serialised string), its rows sum to the JSON branch’s totals, and its header carries the columns’ LABELS rather than the retired writer’s snake_case keys.
4. In D42.2’s shape: the request enqueues, waits briefly and returns the file for the sizes this URL has always served, and hands back the export job to poll for the ones it never could — a heavy report is never built inline.
5. `POST /admin/reports/{key}/export` gates the personal columns exactly as `/admin/exports/` does: naming one without the report’s personal-column permission is refused rather than dropped, taking one needs a stated reason, and the file is collected through the same requester-bound signed link.
6. Reports contain no customer PII beyond what the contract lists, and require `orders:manage`.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.46 — Campaigns & coupons `effort:M` · deps: T30.6

**Goal / why:** The two promotion mechanisms: scheduled campaigns and coupon codes with their gate and effect rules. Both reduce what a customer pays, so both need their limits proved rather than assumed.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/campaigns.routes.ts` · `src/routes/admin/coupons.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/campaigns/`
- [ ] `POST /admin/campaigns/`
- [ ] `PATCH /admin/campaigns/{id}`
- [ ] `DELETE /admin/campaigns/{id}`
- [ ] `GET /admin/coupons/`
- [ ] `POST /admin/coupons/`
- [ ] `GET /admin/coupons/{id}`
- [ ] `PATCH /admin/coupons/{id}`
- [ ] `DELETE /admin/coupons/{id}`
- [ ] `GET /admin/coupons/rule-types`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. ⚠️ Coupon total-redemption and per-user caps are counters read before an insert — the #119 shape. Two concurrent redemptions of the last use must not both succeed; if they do, open a `type::bug` linked to #119 rather than skipping quietly.
2. A campaign takes effect only inside its window: a cart read before, during and after returns the three documented prices.
3. Every gate and effect rule type in the registry has at least one admin-write scenario proving the rule is validated at write time, not only at apply time.
4. Editing a coupon does not change the discount already snapshotted on a placed order.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.47 — Customer groups & price lists `effort:M` · deps: T30.6

**Goal / why:** Customer segmentation and the price lists attached to it (M29 T29.10) — group CRUD, price-list CRUD and per-customer group assignment.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/customer-groups.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/commerce/customers/{userId}/groups`
- [ ] `PUT /admin/commerce/customers/{userId}/groups`
- [ ] `GET /admin/commerce/groups`
- [ ] `POST /admin/commerce/groups`
- [ ] `PATCH /admin/commerce/groups/{id}`
- [ ] `DELETE /admin/commerce/groups/{id}`
- [ ] `GET /admin/commerce/price-lists`
- [ ] `POST /admin/commerce/price-lists`
- [ ] `PATCH /admin/commerce/price-lists/{id}`
- [ ] `DELETE /admin/commerce/price-lists/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Assigning a customer to a group changes the price the catalog returns for that customer, asserted through the public catalog read.
2. A customer in two groups with conflicting price lists resolves by the documented precedence rather than by row order.
3. Deleting a group in use reassigns or refuses per contract and never leaves a customer pointing at a missing group.
4. A price list entry in a currency with no exchange rate is rejected at write time.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.48 — Sale-rule panels & currencies `effort:M` · deps: T30.6

**Goal / why:** The per-content-type sale-rule panels with their dry-run preview, and the currency and exchange-rate registry they price against (M29 T29.2–T29.5).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/sale-rules.routes.ts` · `src/routes/admin/currencies.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/content-types/{key}/sale-rules`
- [ ] `PUT /admin/content-types/{key}/sale-rules`
- [ ] `POST /admin/content-types/{key}/sale-rules/preview`
- [ ] `GET /admin/currencies/`
- [ ] `POST /admin/currencies/`
- [ ] `GET /admin/currencies/{code}`
- [ ] `PATCH /admin/currencies/{code}`
- [ ] `GET /admin/currencies/{code}/rates`
- [ ] `POST /admin/currencies/{code}/rates`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The dry-run preview does not persist anything: after a preview the stored rules are byte-identical.
2. A panel field is validated against its typed descriptor — a percent above its maximum, an unknown enum value — with the field named, and an unknown panel key is rejected.
3. Disabling a currency removes it from `GET /config/` and from catalog pricing without breaking orders already placed in it.
4. A rate write is effective-dated and the newest rate wins; conversions fall back to the documented behaviour when the newest rate is stale.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.49 — Payment methods & transactions `effort:M` · deps: T30.6

**Goal / why:** Payment path configuration behind the provider seam, plus the transaction grid where offline payments are confirmed or rejected. Confirming a transaction moves an order, so this is a money-write dressed as a back-office list.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/payment-methods.routes.ts` · `src/routes/admin/payment-transactions.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/payments/methods`
- [ ] `POST /admin/payments/methods`
- [ ] `GET /admin/payments/methods/{id}`
- [ ] `PATCH /admin/payments/methods/{id}`
- [ ] `DELETE /admin/payments/methods/{id}`
- [ ] `POST /admin/payments/methods/{id}/restore`
- [ ] `GET /admin/payments/transactions`
- [ ] `POST /admin/payments/transactions/{id}/confirm`
- [ ] `GET /admin/payments/transactions/{id}/receipt`
- [ ] `POST /admin/payments/transactions/{id}/reject`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Provider credentials are write-only: stored encrypted, returned masked to field names, and absent from list, detail and error responses alike.
2. Confirming a transaction drives its order to paid exactly once — a repeated confirm is idempotent and does not double-settle or re-fire notifications.
3. Rejecting a transaction fails the order's payment without cancelling an order that has already been paid by another tender.
4. Restoring a soft-deleted payment method returns it to the public `GET /checkout/payment-methods` for its currencies only.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.50 — Admin orders & the order-workflow engine `effort:L` · deps: T30.6

**Goal / why:** Order management — the queue, detail, status transitions and refunds — together with the data-driven workflow that defines which transitions exist at all (M29 T29.13).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/orders.routes.ts` · `src/routes/admin/order-workflow.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/order-workflow/`
- [ ] `PUT /admin/order-workflow/states`
- [ ] `DELETE /admin/order-workflow/states/{key}`
- [ ] `PUT /admin/order-workflow/transitions`
- [ ] `DELETE /admin/order-workflow/transitions/{key}`
- [ ] `GET /admin/orders/`
- [ ] `GET /admin/orders/{id}`
- [ ] `POST /admin/orders/{id}/coupons/{code}/release`
- [ ] `POST /admin/orders/{id}/refund`
- [ ] `PATCH /admin/orders/{id}/status`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A transition not permitted by the configured workflow is refused, and an admin-seeded new state becomes usable with no deploy — the point of the engine.
2. A refund is capped at the card portion of the tender and never exceeds the amount paid; a repeated refund request does not refund twice.
3. Every transition round-trips an `OrderEvent` naming the acting admin, and its configured effects (wallet settle/release, cashback, notification) fire exactly once.
4. Deleting a workflow state or transition still referenced by live orders is refused rather than stranding them in an unreachable state.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.51 — Admin wallets `effort:M` · deps: T30.6

**Goal / why:** Staff wallet operations: create, read with history, freeze/reactivate, manual adjustment and the backfill. Manual adjustment creates money, which is why it is audited and reason-gated.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/wallet.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/wallets/`
- [ ] `POST /admin/wallets/`
- [ ] `GET /admin/wallets/{id}`
- [ ] `POST /admin/wallets/{id}/adjust`
- [ ] `GET /admin/wallets/{id}/entries`
- [ ] `GET /admin/wallets/{id}/entries/{entryId}`
- [ ] `POST /admin/wallets/{id}/status`
- [ ] `GET /admin/wallets/{id}/summary`
- [ ] `POST /admin/wallets/backfill`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An adjustment requires a reason and writes an audit entry naming the admin, the wallet and the amount; a self-credit is refused.
2. A frozen wallet refuses spending at checkout while remaining readable, and reactivating restores it — proved through the checkout path.
3. Backfill is idempotent: running it twice provisions no duplicate wallets, asserted over the rows.
4. The whole plugin is feature-gated on `wallet`: with the flag off every endpoint 404s and the admin nav item is absent.
5. Balances shown here are recomputed from the ledger rather than read from the materialised counter, so a drifted counter is surfaced rather than displayed.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.52 — Admin authentication & self `effort:S` · deps: T30.6

**Goal / why:** Staff login, logout, the self endpoints and the capability set every other admin endpoint is authorised against. If this bundle is wrong, every other back-office bundle is testing the wrong thing.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/auth.routes.ts` · `src/routes/admin/me.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/auth/login`
- [ ] `POST /admin/auth/logout`
- [ ] `GET /admin/auth/me`
- [ ] `PATCH /admin/auth/me`
- [ ] `POST /admin/auth/password-reset`
- [ ] `POST /admin/auth/password-reset/complete`
- [ ] `GET /admin/me`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. `GET /admin/me` returns the caller's resolved capability list, and it matches what the authorisation layer actually enforces — a capability listed but not enforced, or enforced but not listed, is a defect.
2. Login is rate-limited, records a `LoginAttempt` for success and failure alike, and honours the account lockout; the response never distinguishes unknown account from wrong password.
3. An admin whose account was deactivated mid-session is rejected on the next request rather than riding a valid cookie to expiry (M4 T4.12).
4. These are the two operations exempted in `docs/endpoints/conformance-allowlist.json`; this bundle must state whether each exemption is still justified.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.53 — Admin form fields `effort:S` · deps: T30.6

**Goal / why:** The form-builder's field catalogue. Its configuration is what the public submission validator enforces, so a config accepted here becomes a rule on an unauthenticated endpoint.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/form-fields.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/form-fields/`
- [ ] `POST /admin/form-fields/`
- [ ] `GET /admin/form-fields/{id}`
- [ ] `PATCH /admin/form-fields/{id}`
- [ ] `DELETE /admin/form-fields/{id}`
- [ ] `GET /admin/form-fields/{id}/forms`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Each field type rejects an invalid configuration with the offending property named, and a valid one is enforced by the public `POST /forms/{slug}/submissions`.
2. Deleting a field used by a published form follows the documented rule and does not break the public form descriptor.
3. A file-upload field's MIME allowlist and size cap round-trip and are enforced on the public upload route.
4. Only the documented capability may write; the negative case leaves the row unchanged.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.54 — Admin forms & submission export `effort:M` · deps: T30.6

**Goal / why:** Form CRUD, field composition and the submissions CSV export — the export being the one endpoint here that hands customer PII to a browser.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/forms.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/forms/`
- [ ] `POST /admin/forms/`
- [ ] `GET /admin/forms/{id}`
- [ ] `PATCH /admin/forms/{id}`
- [ ] `DELETE /admin/forms/{id}`
- [ ] `GET /admin/forms/{id}/submissions/export`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The export streams CSV with the documented content type and disposition, escapes separators and newlines inside values, and cannot be coerced into a formula injection.
2. The export contains exactly the fields the contract lists and no internal ids, and requires the documented capability.
3. Deleting a form with submissions is refused or soft-deletes per contract — submissions are never orphaned.
4. Changing a form's fields does not retroactively alter stored submission values.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.55 — Admin submissions, status & replies `effort:S` · deps: T30.6

**Goal / why:** The lead inbox: listing, detail, editing, status transitions and staff replies with their outbound email.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/submissions.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/submissions/`
- [ ] `GET /admin/submissions/{id}`
- [ ] `PATCH /admin/submissions/{id}`
- [ ] `GET /admin/submissions/{id}/files/{assetId}`
- [ ] `POST /admin/submissions/{id}/replies`
- [ ] `PATCH /admin/submissions/{id}/status`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A reply round-trips a reply row and enqueues exactly one notification; a failed send does not lose the reply.
2. Status transitions follow the documented pipeline and each writes an event attributable to the acting admin.
3. The listing's filters and pagination hold on an empty result set and on a page beyond the end.
4. Uploaded submission attachments are served through the documented gated path, not as raw storage URLs.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.56 — Admin users: CRUD & export `effort:M` · deps: T30.6

**Goal / why:** The customer record: list with filters, create, read, edit, GDPR delete and CSV export. Every response carries PII, and the delete is a legal obligation rather than a convenience.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/users.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/users/`
- [ ] `POST /admin/users/`
- [ ] `GET /admin/users/{id}`
- [ ] `PATCH /admin/users/{id}`
- [ ] `DELETE /admin/users/{id}`
- [ ] `GET /admin/users/{id}/activity`
- [ ] `GET /admin/users/{id}/sessions`
- [ ] `DELETE /admin/users/{id}/sessions/{sessionId}`
- [ ] `POST /admin/users/{id}/sessions/revoke-all`
- [ ] `GET /admin/users/export`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Delete is the documented GDPR soft-delete with PII scrubbed: after it, the row's personal fields are cleared, the user cannot authenticate, and their placed orders remain financially intact (M4 T4.6).
2. No response at any nesting depth contains `passwordHash`, `twoFactorSecret`, recovery codes or a session token — including the export.
3. The export escapes CSV separators and formula-leading characters and requires `users:manage`.
4. Creating a user provisions what registration provisions (wallets when the feature is on) so the two paths cannot diverge.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.57 — Admin users: status, roles, email & address book `effort:M` · deps: T30.6

**Goal / why:** The privileged mutations on a user: activation, role and admin-role changes, the re-verified email change, and staff access to the customer's addresses. Privilege escalation lives here or nowhere.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/users.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/users/{id}/activate`
- [ ] `GET /admin/users/{id}/addresses`
- [ ] `DELETE /admin/users/{id}/addresses/{addressId}`
- [ ] `POST /admin/users/{id}/deactivate`
- [ ] `PATCH /admin/users/{id}/email`
- [ ] `PATCH /admin/users/{id}/role`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An admin cannot escalate their own role, and cannot grant a capability they do not themselves hold; both are refused and audited.
2. Deactivation takes effect on the victim's next request rather than at token expiry, proved by using their existing cookie.
3. An email change requires re-verification: the address is not usable for login until verified, and the pending state round-trips.
4. Every action in this bundle writes an audit entry naming the acting admin, the target user and the change.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.58 — Admin settings `effort:S` · deps: T30.6

**Goal / why:** The typed setting registry: read, create, update and delete by key. Settings change behaviour everywhere, so the type validation and the public-exposure boundary are the bundle.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/settings.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/settings/`
- [ ] `POST /admin/settings/`
- [ ] `GET /admin/settings/{key}`
- [ ] `PATCH /admin/settings/{key}`
- [ ] `DELETE /admin/settings/{key}`
- [ ] `DELETE /admin/settings/{key}/override`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A value that does not match its registered type is rejected with the key named; a value that does round-trips and takes effect on the surface that reads it.
2. A setting not on the public allowlist never appears in `GET /settings/` or `GET /config/`, however it was written.
3. Deleting a seeded setting restores its registered default rather than leaving readers with `undefined`.
4. Writes require `settings:manage` and are audited with the old and new values redacted where the registry marks them secret.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.59 — Notification channels `effort:M` · deps: T30.6

**Goal / why:** Provider configuration for notification delivery, including the test-send and verify actions. Credentials live here, which makes it the highest-value target in the back office.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 10 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/`, 2 reached only from elsewhere in the suite and 2 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/notification-channels.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/notifications/channels/`
- [ ] `POST /admin/notifications/channels/`
- [ ] `GET /admin/notifications/channels/{id}`
- [ ] `PATCH /admin/notifications/channels/{id}`
- [ ] `DELETE /admin/notifications/channels/{id}`
- [ ] `GET /admin/notifications/channels/{id}/patterns`
- [ ] `PUT /admin/notifications/channels/{id}/patterns`
- [ ] `DELETE /admin/notifications/channels/{id}/patterns/{patternId}`
- [ ] `POST /admin/notifications/channels/{id}/test`
- [ ] `POST /admin/notifications/channels/{id}/verify`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Credentials are write-only: stored encrypted, returned masked to field names, and absent from list, detail, test and error responses.
2. The test-send does not persist a delivery record for a real event and cannot be used to send arbitrary content to an arbitrary address.
3. Deleting a channel still routed to by an enabled event is refused or falls back per contract, never silently dropping notifications.
4. Verification failure returns the documented error without echoing the provider's raw response, which may contain the credential.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.60 — Notification events, routing & templates `effort:L` · deps: T30.6

**Goal / why:** The event catalogue, per-channel routing toggles, and template editing with preview and reset — nine endpoints, all nested under an event key and a channel KIND (M41 T41.1a renamed the segment: templates and routing attach to the kind, credentials to the provider type).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 10 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` and 2 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/notification-events.routes.ts` · `src/routes/admin/notification-templates.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/notifications/events/`
- [ ] `GET /admin/notifications/events/{key}`
- [ ] `PATCH /admin/notifications/events/{key}`
- [ ] `PATCH /admin/notifications/events/{key}/channels/{channelKind}`
- [ ] `GET /admin/notifications/events/{key}/templates/{channelKind}`
- [ ] `PUT /admin/notifications/events/{key}/templates/{channelKind}`
- [ ] `POST /admin/notifications/events/{key}/templates/{channelKind}/preview`
- [ ] `POST /admin/notifications/events/{key}/templates/{channelKind}/reset`
- [ ] `POST /admin/notifications/events/{key}/templates/{channelKind}/test-send`
- [ ] `POST /admin/notifications/events/{key}/test`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A template referencing an unknown variable is rejected or renders per the documented fallback, and preview renders with sample context without sending anything or persisting a delivery.
2. Reset restores the seeded default exactly, and an event whose template was never customised resets to the same content.
3. Disabling a channel for an event stops that channel's delivery while leaving the others firing, asserted by triggering the event.
4. An unknown event key or channel type 404s rather than creating a routing row for something that cannot fire.
5. No template body or preview may echo a channel credential or an internal id that is not in the documented variable set.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.61 — Dashboard layout & admin navigation `effort:M` · deps: T30.6

**Goal / why:** What an admin sees on landing: the widget catalogue, their saved layout and its data, and the capability-filtered navigation tree with its badges.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` and 1 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/dashboard.routes.ts` · `src/routes/admin/navigation.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/dashboard/`
- [ ] `PUT /admin/dashboard/layout`
- [ ] `GET /admin/dashboard/widgets`
- [ ] `GET /admin/dashboard/widgets/{key}`
- [ ] `GET /admin/navigation/`
- [ ] `PUT /admin/navigation/preferences`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Both the widget catalogue and the navigation tree are filtered by the caller's capabilities: an admin without `orders:manage` sees neither the orders widget nor the orders nav item.
2. A widget belonging to a disabled feature is absent from the catalogue and 404s on direct read.
3. Saving a layout referencing an unknown or unpermitted widget key is rejected rather than persisting a layout that will 404 on load.
4. Nav badge counts are scoped to what the caller may see and are computed rather than cached stale.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.62 — Saved views `effort:S` · deps: T30.6

**Goal / why:** Per-admin and shared list views with a team default — small, but the private/shared boundary is a real access-control question.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 5 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` and 3 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/saved-views.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/saved-views/`
- [ ] `POST /admin/saved-views/`
- [ ] `PATCH /admin/saved-views/{id}`
- [ ] `DELETE /admin/saved-views/{id}`
- [ ] `POST /admin/saved-views/{id}/default`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A private view is invisible to another admin, and a shared one is visible; both proved with two seeded admins.
2. Only the owner or an admin with the documented capability may edit or delete a shared view.
3. Setting a team default clears the previous default for that resource, leaving exactly one.
4. A view whose filter references a resource the caller cannot see is rejected or filtered per contract rather than becoming a data-leak side channel.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.63 — Feature flags, the i18n workbench & bulk actions `effort:M` · deps: T30.6

**Goal / why:** Three platform levers: the feature registry that gates whole modules, the translation workbench with its coverage report, and the bulk-action engine that mutates many rows at once.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/features.routes.ts` · `src/routes/admin/i18n.routes.ts` · `src/routes/admin/bulk.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/bulk/{resource}`
- [ ] `GET /admin/bulk/{resource}/actions`
- [ ] `GET /admin/features/`
- [ ] `PUT /admin/features/`
- [ ] `PATCH /admin/features/{key}`
- [ ] `GET /admin/i18n/coverage`
- [ ] `GET /admin/i18n/translatable`
- [ ] `GET /admin/i18n/translatable/{entityType}/{id}`
- [ ] `PUT /admin/i18n/translatable/{entityType}/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Toggling a feature off removes its endpoints (404), its nav items and its widgets, and toggling it back restores them — the M23 T23.4 gating contract, asserted end to end.
2. A feature cannot be enabled while a dependency is off, and disabling a feature with dependents is refused or cascades per contract.
3. A bulk action is all-or-nothing per the documented semantics: a payload with one invalid id does not half-apply, and the result reports per-id outcomes.
4. Bulk actions are capability-checked per resource — not just at the route — and every applied action is audited.
5. The i18n coverage report's counts match the translation rows, and writing a translation for an unknown entity type or field key is rejected.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.64 — Audit log, login attempts, newsletter subscribers & global search `effort:S` · deps: T30.6

**Goal / why:** The back office's read-only observability surfaces: the audit trail, the login-attempt log, the newsletter subscriber list with its export, and cross-resource global search.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 10 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` and 6 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/audit-logs.routes.ts` · `src/routes/admin/security.routes.ts` · `src/modules/engagement/newsletter/routes/admin-newsletter.routes.ts` · `src/routes/admin/search.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/audit-logs/`
- [ ] `GET /admin/newsletter/subscribers`
- [ ] `GET /admin/newsletter/subscribers/export`
- [ ] `GET /admin/search/`
- [ ] `GET /admin/security/ip-blocks`
- [ ] `POST /admin/security/ip-blocks`
- [ ] `POST /admin/security/ip-blocks/{id}/lift`
- [ ] `GET /admin/security/ip-blocks/overview`
- [ ] `GET /admin/security/login-attempts`
- [ ] `GET /admin/security/sensitive-actions`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Global search results are filtered by the caller's capabilities — an admin without `users:manage` never sees a user in the results, not even as a title.
2. The audit log is append-only through the API: there is no write endpoint, and its entries are readable only with the documented capability.
3. The login-attempt log shows failures without revealing whether the account exists, and is paginated with a bounded page size.
4. The subscriber export escapes CSV separators and formula-leading characters, and honours unsubscribed state rather than exporting addresses that opted out.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.65 — Roles, grants & assignment `effort:M` · deps: T30.6

**Goal / why:** Roles as data (M33 T33.1c): create, edit and delete a role, and replace its grants. This is the surface that decides what every other admin endpoint will allow, so its own authorisation and its cache behaviour are the bundle.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/roles.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/roles`
- [ ] `POST /admin/roles`
- [ ] `GET /admin/roles/{id}`
- [ ] `PATCH /admin/roles/{id}`
- [ ] `DELETE /admin/roles/{id}`
- [ ] `PUT /admin/roles/{id}/capabilities`
- [ ] `GET /admin/roles/capabilities`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A grant added or revoked reaches every holder on their VERY NEXT request — no TTL is waited out — proved by calling a gated endpoint with the holder's existing cookie before and after.
2. Deleting a role that people hold is refused with the holder count named, and `?reassignTo=` is the only way to remove one, so nobody's access disappears as a side effect.
3. A system role cannot be deleted, and no role can be re-keyed: a key is the address code and seeds use, not a label.
4. An unknown capability is refused at BOTH layers — by the schema enum at the route, and by the service for any caller that bypasses it.
5. Editing a role is refused when the actor does not outrank it, in BOTH directions — widening it and stripping it.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.66 — Organizations: the company record `effort:M` · deps: T30.6

**Goal / why:** Organisations as first-class parties (M33 T33.4c): CRUD for platform administrators. The bundle is the BOUNDARY — every route names an organisation in its path, and the permission gate above it answers a question about the organisation the caller is ACTING in, which may be a different one.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/organizations.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/organizations`
- [ ] `POST /admin/organizations`
- [ ] `GET /admin/organizations/{id}`
- [ ] `PATCH /admin/organizations/{id}`
- [ ] `DELETE /admin/organizations/{id}`
- [ ] `GET /admin/organizations/{id}/storefront-keys`
- [ ] `POST /admin/organizations/{id}/storefront-keys`
- [ ] `DELETE /admin/organizations/{id}/storefront-keys/{keyId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Every route naming an organisation refuses a caller acting elsewhere with a 404, not a 403 — asserted per endpoint, because a caller must not learn an organisation exists by watching the status code change.
2. Listing and creating are refused to an organisation admin entirely: enumerating the tenant list is the disclosure the acting-organisation refusal exists to prevent, and there is no context to act inside before an organisation exists.
3. The root organisation cannot be deleted, re-keyed or suspended — the key is an address the code uses, and suspending root would suspend every account on the instance at once.
4. `isRoot` is never settable through the API: the schema refuses the field outright, and a partial unique index refuses a second root underneath.
5. An organisation admin who omits `X-Organization` acts at root, holds nothing there, and is refused: the failure mode is closed.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.67 — Memberships & invitations `effort:M` · deps: T30.6

**Goal / why:** The membership lifecycle and the signed, single-use invitation that starts it (M33 T33.4c). An invitation is a CREDENTIAL, so the bundle is what happens when one is replayed, aimed at somebody else, or used after it expired — not whether the happy path works.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/organizations.routes.ts` · `src/routes/account/me-organizations.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/organizations`
- [ ] `POST /me/organizations/invitations/{token}/accept`
- [ ] `GET /admin/organizations/{id}/invitations`
- [ ] `POST /admin/organizations/{id}/invitations`
- [ ] `DELETE /admin/organizations/{id}/invitations/{invitationId}`
- [ ] `GET /admin/organizations/{id}/members`
- [ ] `PATCH /admin/organizations/{id}/members/{userId}`
- [ ] `DELETE /admin/organizations/{id}/members/{userId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An invitation is single-use, expiring, and bound to BOTH the organisation and the invited address; replaying an accepted one returns 410 and mints no second membership.
2. No response body ever carries the raw token — it leaves the system once, by email, and only its SHA-256 hash is stored, so a database dump contains nothing usable.
3. One PENDING invitation per address per organisation: a second is refused, and revoking the first releases the address, so live tokens cannot pile up.
4. An invitee with no account is invitable and joins once they sign in with that address — acceptance is not an admin act, since the commonest invitee holds no back-office role anywhere.
5. No change may leave an organisation with no administrator — removal, suspension and demotion alike — and nobody can be removed from the root organisation, where a trigger would re-enrol them anyway.
6. Every lifecycle event notifies the person whose access changed; invitation-accepted goes to the inviter rather than the ops inbox.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.68 — Permissions: the vocabulary, and who holds it `effort:M` · deps: T30.6

**Goal / why:** The permission catalog the panel renders, the diagnostic that explains a refusal (#151), and the roles a person holds — including the end date a grant may carry (#150). The bundle is one question asked three ways: what may this account do, and why.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/permissions.routes.ts` · `src/routes/admin/roles.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/permissions`
- [ ] `GET /admin/permissions/explain`
- [ ] `GET /admin/users/{id}/roles`
- [ ] `PUT /admin/users/{id}/roles`
- [ ] `PATCH /admin/users/{id}/roles/{roleId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The catalog includes a content type created a moment ago, with no restart — it is generated at read time, not from a build-time list.
2. Developer-tier rows are FLAGGED rather than omitted, so the panel can decide between hiding and disabling them.
3. The explanation AGREES with the gate: for the same actor and permission, `allowed` matches whether the real route refuses the request — asserted against a route where a coarse grant covers reading and not writing.
4. The explanation names the subject with the closed actor shape and nothing else, and asking about somebody other than yourself additionally requires `users.view`.
5. Assignment is wholesale (PUT): roles left out of the body are dropped, an expiry already set on a kept role survives it, and the response carries the resolved capability set.
6. A grant given an end date stops applying at that instant with no sweep having run, and putting an end date on the last permanent `instance:manage` holder is refused.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.69 — Support sessions: acting as a user `effort:M` · deps: T30.6

**Goal / why:** Signing in AS somebody, for support (M34 T34.1). The bundle is the REFUSALS: who may start one, against whom, whether they are at the keyboard, and whether stopping really stops.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L3 identity · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/impersonation.routes.ts` · `src/routes/auth/auth.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /auth/impersonate/stop`
- [ ] `POST /admin/users/{id}/impersonate`
- [ ] `POST /admin/users/{id}/impersonate/readonly`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Starting requires BOTH the permission and a fresh step-up, and each is refused on its own — an operator holding the permission with a stale step-up gets the step-up challenge, not a flat 403, because 're-authenticate' and 'you may not' are different answers.
2. The privilege guard refuses a target ranked at or ABOVE the operator — equal counts — and always refuses an install-tier account whatever the operator's rank.
3. The resulting session resolves as the customer, reports itself as impersonated on every `/auth/me`, and cannot reach `/admin` even when the subject is an administrator ranked below the operator.
4. It cannot be extended: no refresh token is issued, and presenting the operator's own to `POST /auth/refresh` is refused rather than silently ending the visit.
5. Stopping kills the token itself, not merely the cookie — the same token presented afterwards fails — and hands the operator back their own session in one call.
6. Start and stop are both audited against the OPERATOR, naming the subject; an unknown or erased subject 404s in the ordinary shape and is not an existence oracle.
7. A READ-ONLY visit refuses every mutating method on every route — including one the denylist has never heard of — with `POST /auth/impersonate/stop` as the single exemption, and it cannot be widened from inside the session by any header, body or parameter.
8. The two kinds are separately grantable: `impersonation_readonly:manage` alone starts the read-only visit and is refused the writing one at the gate, while `impersonation:manage` starts either.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.70 — A person's own data export `effort:S` · deps: T30.6

**Goal / why:** The right of access (#547): asking for a copy of everything the instance holds about you, and finding out whether it is ready. Two endpoints, under the floor of five, because there is nothing else in this codebase that belongs beside them — padding it with unrelated routes would make a worse unit of work than a small one.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L3 identity · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/data-export.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/data-export`
- [ ] `POST /me/data-export`
- [ ] `GET /me/data-export/{token}/download`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The request is refused without a recent re-authentication, and refused again for an impersonated session — with the refusal audited under both identities.
2. A second request while one is pending is refused rather than queued or substituted, and the per-account daily ceiling answers 429 while the address-level limiter is still untouched.
3. Neither response carries the bundle, the collection token or the object key; the status endpoint answers for the caller alone and there is no id in either route to get wrong.
4. A job that fails leaves the request in a FAILED state with a short reason, never PENDING forever, and the reason quotes no database error.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.71 — What an instance asks its people `effort:S` · deps: T30.6

**Goal / why:** Profile field definitions (M35 T34.5a): the SHAPE of every person's record, declared rather than migrated. The bundle is the two promises a definition makes — that a `unique` field is enforced by the database rather than by a check that races, and that a definition cannot be deleted out from under the answers people gave it.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/profile-fields.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/profile-fields`
- [ ] `GET /admin/profile-fields/`
- [ ] `POST /admin/profile-fields/`
- [ ] `GET /admin/profile-fields/{id}`
- [ ] `PATCH /admin/profile-fields/{id}`
- [ ] `DELETE /admin/profile-fields/{id}`
- [ ] `POST /admin/profile-fields/{id}/deactivate`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. `type` is refused unless the `profile` surface accepts it — a `reference`, a `group` or an `album` cannot become a profile field, whatever the request says.
2. Declaring a field unique builds a real partial index: two concurrent writes of the same value cannot both succeed, and the flag is refused outright when existing answers already collide.
3. A key that is not lower-snake never reaches a statement — it names both a JSON path and an index, neither of which takes a bind parameter.
4. `key` cannot be changed after creation, and deleting a definition anybody still answers is refused with the count, not silently orphaning their values.
5. Every route is gated on `profile_fields.*` rather than on `users.*`: an operator who may edit a customer may not thereby add a required question to every registration.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.72 — What a resource's fields are `effort:S` · deps: T30.6

**Goal / why:** The field metadata contract (M35 T35.3a): one shape describing any field, on any of the five surfaces, so a panel generates its editors instead of hardcoding a screen per resource. The bundle is what the shape must NOT do — vary by surface, carry presentation, or claim a permission the surface itself does not require.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/field-metadata.routes.ts` · `src/routes/admin/content-field-metadata.routes.ts` · `src/routes/admin/form-field-metadata.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/field-metadata/content/{key}`
- [ ] `GET /admin/field-metadata/form/{key}`
- [ ] `GET /admin/field-metadata/option-sources`
- [ ] `GET /admin/field-metadata/profile`
- [ ] `GET /admin/field-metadata/setting/{key}`
- [ ] `GET /admin/field-metadata/spec/{key}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. All five responses validate against the SAME field schema; a surface-specific key would fail the schema rather than reach a client.
2. No response at any depth carries presentation — no width, colour, icon, modal size or class name — including inside a definition's stored `config`.
3. Each route is gated by its own surface's READ permission, and an admin holding one surface's rights is refused the other four.
4. A content type created through the API a moment ago has metadata immediately, with no restart and no deploy.
5. `readOnly` reports the acting organisation's view of a setting (#153), and the write path refuses exactly the keys it flags.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.73 — The rules an upload is accepted under `effort:S` · deps: T30.6

**Goal / why:** Named upload policies (M36 T36.1d): the counts, byte bounds, allowed types and renditions a field selects by name and the server enforces at the storage boundary. The bundle is what a policy must not allow anybody to do — rename it, delete one something still uses, or loosen it without leaving a trace.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/upload-policies.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/upload-policies/`
- [ ] `POST /admin/upload-policies/`
- [ ] `GET /admin/upload-policies/{id}`
- [ ] `PATCH /admin/upload-policies/{id}`
- [ ] `DELETE /admin/upload-policies/{id}`
- [ ] `POST /admin/upload-policies/{id}/regenerate`
- [ ] `POST /admin/upload-policies/{id}/simulate`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Every route is gated on `media.config` rather than `media.create`: an operator who may add a photo to the library may not thereby decide what any file is allowed to be.
2. `key` cannot be changed after creation — it is the address every field configuration points at, and the schema refuses the attempt rather than ignoring it.
3. Deleting a seeded system policy is refused, and so is deleting one a content field, a form field or a UGC context still names — with the references listed, never a silent fall back to the looser default.
4. Every write records an AuditLog row carrying the limits BEFORE and after, so a loosened bound is traceable rather than merely dated.
5. Sizes are whole numbers of bytes at every boundary; a fractional or inverted bound is a keyed 422 naming the field, and `kindMaxBytes` accepts only real asset kinds.
6. The simulation (M56 T56.3, #213) answers with the SAME functions the real upload composes, in the same order — asserted by a parity table run through both paths per row, with each row's own expected verdict asserted first so a table that stopped exercising a rule fails rather than agreeing with itself on the wrong answer.
7. A refusal carries the real refusal's message key AND its parameters, so a client renders one sentence for both paths and "the file is too large" never arrives with a blank where the limit should be.
8. `checksNotEvaluated` names the byte-content check on EVERY answer including an accepted one — a simulation has no file, so `accepted: true` means accepted by every rule decidable without it, and an unnamed omission would be read as a guarantee.
9. A descriptor that violates several rules reports the one the upload would give FIRST, asserted with a file that breaks the ceiling, the type list, the extension list and the kind list at once.
10. A negative or fractional size, an empty filename and a value that is not a media type are each refused rather than coerced — a negative size compared against a ceiling silently answers yes.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.74 — A record's change history `effort:S` · deps: T30.6

**Goal / why:** The field-level change history (M37 T37.1c): one route addressed by target type, over the table that deliberately holds VALUES where the audit log deliberately does not. The bundle is the two things that keep that reversal safe — the gate follows the target, and a field's sensitivity decides what a reader may see. Three endpoints, under the floor of five, and deliberately so: the routes are polymorphic, so the scenario class is eight target types against one handler rather than eight handlers, and padding it with unrelated routes would make a worse unit of work than a small one. M56 T56.6 (#226) adds the REVERSE read, which is the same table asked the opposite question and needs its own gate.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/history.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/history/{targetType}/{targetId}`
- [ ] `POST /admin/history/{targetType}/{targetId}/restore`
- [ ] `POST /admin/history/search`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The capability required is the TARGET's own: an admin who may read settings and not users is refused a user's history and served a setting's, on the same route.
2. A field whose sensitivity withholds its values returns `valuesRecorded: false` with both values null, which is a different answer from a field that changed to null — and the withheld value appears nowhere in the payload at any depth.
3. A target the caller cannot see answers 404, never 403: a 403 would confirm the id is real.
4. An untracked target type answers 404 rather than an empty page, so 'no history' and 'no such history' are distinguishable.
5. Field labels are localised through the message catalog for the negotiated locale, and a column with no entry renders as its own name rather than blank.
6. M56 T56.6 (#226) — the reverse read needs BOTH `history:search` and the target type's own capability, asserted in each direction: search-only is 403, target-only is 403, both is 200. One capability would make this endpoint a way around every gate the forward read preserves.
7. A search whose matches all lie outside the caller's organisation returns the SAME response as one that matched nothing — status, body and pagination metadata compared between two actual responses, not two expectations that happen to agree. The total counts visible rows only, or it is an oracle.
8. A field recorded without its values, an excluded field and a field the registry does not list are refused IDENTICALLY, so the endpoint cannot be used to map the columns of a table the caller may not read.
9. The search value travels in a BODY, never a query string: it can be personal data, and a query string reaches the access log, the `Referer` header, browser history and every proxy between.
10. Every search is itself audited, naming the caller, the target type and the field — and never the value, because an audit log holding a forensic tool's search terms is a second copy of what is being investigated.
11. An operator can actually HOLD the capability: the test BUILDS one granted `history:search` plus the target capability and passes the gate, rather than asserting the string is in a catalog.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.75 — A record's timeline `effort:S` · deps: T30.6

**Goal / why:** The generalised timeline (M37 T37.2): what the WORK did, as opposed to what the data did. The bundle is the scope guard — the order workflow is ADAPTED, never migrated — and the confirmation semantics, where who attested and when is the fact being recorded. Three endpoints, under the floor of five, because there is nothing else that belongs beside them: padding it with unrelated routes would make a worse unit of work than a small one.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/timeline.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/timeline/{targetType}/{targetId}`
- [ ] `POST /admin/timeline/{targetType}/{targetId}/nodes`
- [ ] `POST /admin/timeline/nodes/{nodeId}/confirm`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An undeclared `(kind, type)` for a target type is refused at the write; the vocabulary is declared per target, never a free string.
2. An order's existing `order_events` rows appear in its timeline through the adapter, and the order suites pass unmodified — `order_events` and `order_transitions` are not migrated away.
3. A node carries its actor, and a node written with no request in scope carries the system sentinel rather than null.
4. `confirmable` and `confirmedAt` are both explicit in the read shape: a client cannot render a not-confirmable node as an unconfirmed one.
5. Confirming is gated on the target's confirm PERMISSION rather than its read capability, a second confirmation is refused 409, and a non-confirmable kind is refused 409.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.76 — Internal remarks `effort:S` · deps: T30.6

**Goal / why:** The back office's working memory (M37 T37.3): a note against a record, attributed, and never visible to a customer. The bundle is the one risk this feature has — an internal remark reaching a customer payload — plus the authorship rules and the thread read that must stay one query.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/remarks.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `PATCH /admin/remarks/{id}`
- [ ] `DELETE /admin/remarks/{id}`
- [ ] `GET /admin/remarks/{targetType}/{targetId}`
- [ ] `POST /admin/remarks/{targetType}/{targetId}`
- [ ] `GET /admin/remarks/threads/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Every route is reached through a TARGET and gated on that target's own capability; remarks on a record the caller may not read are unreachable, and the answer is 404 rather than a 403 that would confirm the record exists.
2. A reply carries the FIRST remark's id as its thread root, so a whole thread is one indexed query and never a recursive walk up `parentId`.
3. A pinned remark sorts first regardless of age, and the sort is served by the index rather than applied after the read.
4. Only the author may edit or delete; another operator holding the same capability is refused.
5. The model carries NO contact columns, asserted against the schema — the precedent's table grew five of them in one migration and became a CRM record.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.77 — Cross-entity labels `effort:S` · deps: T30.6

**Goal / why:** Operational labels across entity types (M37 T37.4): the cheapest way to let a team model a process the software has not formalised. The bundle is what keeps a label from becoming something else — it is not taxonomy, it is never in a customer payload, and it cannot be stuck on a record type nobody declared it for.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/labels.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/labels/`
- [ ] `POST /admin/labels/`
- [ ] `PATCH /admin/labels/{id}`
- [ ] `DELETE /admin/labels/{id}`
- [ ] `GET /admin/labels/{id}/operators`
- [ ] `PUT /admin/labels/{id}/operators`
- [ ] `PUT /admin/labels/{key}/on/{ownerType}/{ownerId}`
- [ ] `DELETE /admin/labels/{key}/on/{ownerType}/{ownerId}`
- [ ] `GET /admin/labels/records/{ownerType}/{ownerId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Applying a label to an owner type it was not declared for is refused 422; an empty declaration means every declared type, a non-empty one is a closed list.
2. Applying a label that is already there is idempotent, not an error — a bulk apply over a selection that already includes labelled rows is the normal case.
3. Assignment is gated on the OWNER's capability, not the label's: putting a mark on an order requires the right to manage orders.
4. Deleting a label removes its assignments and audits how many, because that count cannot be recovered afterwards.
5. No label appears in any customer-facing response schema — covered by the T37.3b sweep rather than by a per-endpoint assertion.
6. M56 T56.7 (#227) — a label restricted to particular operators is ABSENT from another operator's list AND refused at the assignment endpoint when they name its key directly. The second half is the feature: the precedent this comes from stores the list and enforces nothing, which is a filtered dropdown rather than a control.
7. An empty operator list means EVERYONE, asserted on an untouched instance: the feature is off until somebody uses it, and no migration made an existing label invisible.
8. Removing an operator from a label does not remove the marks they already applied — a label assignment is a historical claim with an author, and revoking the right to apply one is not revoking what was applied.
9. Managing the operator list needs the same gate as editing the label, and the change is audited: who may use a label is a grant.
10. The operator list carries IDS and never names or addresses — a label screen is a permission surface, not a way to enumerate colleagues.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.78 — The retention report and the purge dry-run `effort:S` · deps: T30.6

**Goal / why:** What may be purged, what purges it, what the last run took (M37 T37.5b) and what the NEXT run would take (M56 T56.2, #231). Two endpoints, under the floor of five, and deliberately so: both are reports rather than list views, and the pair is one subject — a scheduled delete loop over production data, answerable before it runs and after it ran. The thing the first exists to show is which purgeable tables have NO job, so that 'nobody has decided about this one' is a visible state instead of an absence; the thing the second exists to show is that its counts come from the same predicate the delete uses.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/retention.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/retention/`
- [ ] `GET /admin/retention/dry-run`
- [ ] `POST /admin/retention/purge`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A purgeable table with no registered job appears with a null job — reported as unpurged rather than omitted.
2. The window shown is the policy's, clamped to its floor, not a literal from the job.
3. The last run's count comes from the audit trail, so it survives log rotation.
4. Gated on `settings:manage`: what the instance deletes on a schedule is operator configuration.
5. No retained table ever appears, because a job targeting one cannot be registered — the boot guard refuses it.
6. The dry-run's count for a job EQUALS what running that job then deletes, asserted per job over one seeded fixture set at one pinned instant — a dry-run computed from a second definition of 'purgeable' is worse than no dry-run at all, because the reassurance is what an operator acts on.
7. The sample carries identifiers and nothing else, asserted on the serialised response bytes against a fixture whose address and user-agent are sentinels — `LoginAttempt` alone holds both, and a report naming rows about to be deleted must not become a copy of them.
8. `notCovered` names every deletion path the report cannot see — the export-file sweep, count-bounded tables, and cascades — because a complete-looking report of a delete loop will be read as complete.
9. A table with no job reports a NULL count and a reason, never 0: 'no sweep looks at this' and 'the sweep would take nothing' are different answers and an operator acts differently on each.
10. The call writes nothing, asserted over the specific audit rows a purge would have written rather than over a global count.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.79 — Entry layout: rows, shapes, columns and rearrangement `effort:M` · deps: T30.6

**Goal / why:** The structure a composed page has (M46 T46.1a): rows taking a shape from a closed allow-list, and columns derived from that shape. Its own bundle rather than part of the entries one, because what it guards is different — the entries bundle is about publication state, this is about whether a page can be made to render badly.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/content-entry-layout.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/entries/{id}/layout/apply`
- [ ] `PATCH /admin/entries/{id}/layout/arrange`
- [ ] `GET /admin/entries/{id}/rows`
- [ ] `POST /admin/entries/{id}/rows`
- [ ] `PATCH /admin/entries/{id}/rows/{rowId}`
- [ ] `DELETE /admin/entries/{id}/rows/{rowId}`
- [ ] `POST /admin/entries/{id}/rows/copy`
- [ ] `PATCH /admin/entries/{id}/rows/reorder`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A shape outside the allow-list is refused naming it, and a combination that merely sums to twelve (`5-7`) is refused too — what is closed is the list of shapes, not the arithmetic.
2. Layout is opt-in per content type: every route 400s for a type nobody turned it on for, and that type's page payload is unchanged.
3. A reshape that would drop a column still holding a block is refused naming how many, and nothing moves — the same refuse-then-force shape as deleting an attached asset.
4. Deleting a row that holds blocks is refused without `force`; with it, the cascade leaves no orphan block, asserted by a direct query.
5. A presentational property on a row is rejected rather than stored — layout carries widths and ordering, never colour, spacing or typography.
6. A rearrangement is one request and one transaction: a reorder of eight blocks that dies partway leaves the page byte-identical, asserted with a failure injected into the transaction's own client.
7. Two editors arranging from the same version interleave never — the second is refused 409 and the winner's arrangement stands whole.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.80 — Layout templates: create, capture and apply `effort:M` · deps: T30.6

**Goal / why:** Reusable page structures (M46 T46.2). The property the whole bundle exists to pin is that applying a template is a ONE-TIME COPY: a live-linked implementation passes every other assertion here and fails only that one, and the failure it causes in production is a published page restructuring itself because somebody renamed a template.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/layout-templates.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/layout-templates/`
- [ ] `POST /admin/layout-templates/`
- [ ] `GET /admin/layout-templates/{id}`
- [ ] `PATCH /admin/layout-templates/{id}`
- [ ] `DELETE /admin/layout-templates/{id}`
- [ ] `POST /admin/layout-templates/capture`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Editing — or deleting — a template after it was applied leaves pages built from it byte-identical. This is the assertion a live-linked implementation fails.
2. Applying over a page that already has blocks with no `mode` is REFUSED, naming how many rows and blocks are in the way; `append` never renumbers what is there, and `replace` writes an audit row carrying what it destroyed.
3. A template's default block data is validated against its block type at SAVE, not at apply — the person who finds the mistake must be the person who made it.
4. Capture takes structure only unless asked: a template is a shape, and copying a real page's words into a reusable artefact is rarely what the editor meant.
5. Its own permission resource, not a verb on content types: composing a page is an editorial right and deciding which layouts the instance offers is configuration.
6. A capture round-trips — capture, apply to a fresh entry, and the structure matches the source exactly, with the source unmodified.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.81 — Preview links: mint, revoke and audit `effort:S` · deps: T30.6

**Goal / why:** Handing out, and taking back, the ability to read unpublished content (M16 T16.4, M46 T46.3c). Split out of the entries bundle because the scenario class is different in kind: the entries bundle is about publication state, and this is about a credential that travels by itself — a preview URL ends up in a chat window, and what makes that survivable is a short expiry, a per-entry binding and a revocation that works on the next request.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/content-entries.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/entries/{id}/preview-token`
- [ ] `POST /admin/entries/{id}/preview-token/revoke`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A minted token is bound to ONE entry: presenting it for another entry's slug is refused, and editing the entry id inside it breaks the signature rather than reaching the other entry.
2. Revocation stops an outstanding link on the NEXT request, not when it expires, and leaves every other entry's links working.
3. Revoking twice moves the generation twice, so two operators revoking at the same moment cannot cancel each other out.
4. Minting is audited as a delegation of access — and the audit row never carries the token, because the audit log has a wider readership than the people who may mint one.
5. Every preview response carries `no-store` AND `noindex`; the published page next door is still publicly cacheable, so this is a per-route override rather than a blanket one.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.82 — The stock vocabulary `effort:S` · deps: T30.6

**Goal / why:** The kinds and reasons every stock movement is filed under (M38 T38.3a). The bundle exists to hold one distinction to its word: kinds are CODE and reasons are DATA. An operator must be able to tell 'damaged' from 'lost' without a deploy, and must not be able to invent a seventh kind — because an unbounded kind vocabulary makes 'how much did we write off this quarter' unanswerable.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/inventory.routes.ts` · `src/routes/inventory/verification.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /inventory/verify/{serial}`
- [ ] `POST /inventory/waitlist`
- [ ] `GET /inventory/waitlist/unsubscribe/{token}`
- [ ] `POST /inventory/warranty/register`
- [ ] `GET /admin/inventory/items/{serial}`
- [ ] `GET /admin/inventory/kinds`
- [ ] `GET /admin/inventory/reasons`
- [ ] `POST /admin/inventory/reasons`
- [ ] `PATCH /admin/inventory/reasons/{id}`
- [ ] `DELETE /admin/inventory/reasons/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The kinds endpoint is read-only and there is no way to add one: a seventh kind is a code change and the conversation that comes with it.
2. A reason belongs to exactly one kind; creating one under a kind nobody declared is refused 422.
3. A reason's kind and key are immutable once written — movements are already filed under them, and re-filing them retrospectively rewrites history rather than editing it.
4. Deleting a reason any movement gives is refused 409, with deactivation as the answer: the movements citing it have to keep explaining themselves.
5. A system reason — one a write path names in code — may be renamed but never deleted or deactivated, or checkout fails at the point of sale.
6. Everything is gated on `inventory.config` rather than `settings.manage`: the reason list is the shape of every stock report.
7. The PUBLIC serial verification endpoint is an enumeration oracle unless it is built not to be: an unknown serial and one the instance declines to describe must give the byte-identical 404, from the same branch, with no field and no timing that separates them.
8. Verification is closed by default and each disclosable field is opted into separately — an allow-list, so a field added to the model later is invisible until somebody decides otherwise.
9. `acquisitionCostMinor` can never be disclosed publicly, by configuration or otherwise: what a shop paid is not a fact about authenticity, and no setting should be one mis-click from publishing a margin.
10. The operator lookup and the public verification are separate FUNCTIONS, not one function with a flag — a flag is one wrong argument away from publishing everything.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.83 — Admin entries: duplication and machine translation `effort:M` · deps: T30.6

**Goal / why:** Making an entry out of another entry (M45 T45.1) and out of an external model (M45 T45.2). Split from the entries bundle because the scenario class is different in kind: the entries bundle is about publication state, and these two are about DERIVATION — what a copy silently drops, and what leaves the system to a vendor. Three endpoints rather than five, and deliberately so: a bundle padded out with unrelated routes to reach a floor is a bundle nobody reviews as one thing.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/content-entries.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/entries/{id}/duplicate`
- [ ] `POST /admin/entries/{id}/translate`
- [ ] `GET /admin/entries/{id}/translate/{jobId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A duplicate carries every concern the scope names and NONE that it excludes — asserted per concern against a populated fixture, because 'the duplicate looks right' is how a missing feature hides.
2. A duplication that fails partway leaves no entry behind at all, asserted with an injected failure after the blocks are written.
3. A copy is always a DRAFT and takes a fresh slug and url key, whatever the source's status was.
4. A source the operator may not read — another organisation's, or one restricted to roles they lack — is a 404, and no copy of it exists afterwards.
5. A subtree deeper than the documented bound is refused NAMING the depth rather than truncated: a truncated copy looks complete and is not.
6. A `never_send` field's content is absent from the outgoing provider payload — asserted by inspecting the payload, never by trusting the caller.
7. A translated sister is written COMPLETE or not at all: a provider failure on one field leaves no half-written sister, asserted by checking the sister does not exist.
8. Machine output is always a draft and nothing on this path can publish it, asserted by attempting it (D45.1).
9. The kill switch stops every invocation immediately, asserted by invocation count against a faked provider and not by observation.
10. Every invocation is recorded in the usage ledger with its actor, volume, provider and cost — including the ones refused, because a refusal is as much a fact about the month as a spend.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.84 — The assist actions `effort:M` · deps: T30.6

**Goal / why:** A closed set of declared actions that SUGGEST and never write (M45 T45.3). The bundle exists to hold three refusals to their word: there is no endpoint through which a caller supplies prompt text, no action sends a field it did not declare, and nothing here writes or publishes. Its scenario class is EGRESS — what leaves the system to an external vendor — which nothing else in the codebase shares.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 9 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` and 2 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/assist.routes.ts` · `src/routes/admin/automation-providers.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/assist/actions`
- [ ] `POST /admin/assist/actions/{action}/accept`
- [ ] `POST /admin/assist/actions/{action}/run`
- [ ] `POST /admin/assist/suggestions/discard`
- [ ] `GET /admin/automation/providers`
- [ ] `POST /admin/automation/providers`
- [ ] `PATCH /admin/automation/providers/{id}`
- [ ] `DELETE /admin/automation/providers/{id}`
- [ ] `GET /admin/automation/suggestion-quality`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Enumerate the routes: there is no endpoint accepting caller-supplied prompt text, and a body carrying one is REFUSED rather than ignored.
2. Each action's outgoing payload contains exactly its declared fields and nothing else — asserted per action against an entry populated with recognisable extra data.
3. An entry carrying an internal remark, a customer's details or a secret-looking string sends none of them, asserted by scanning the payload rather than by reading the code.
4. A `never_send` field is absent from every action's payload, and the declaration is the field's own — one declaration serving both the translator and the assist boundary.
5. An oversized input is truncated per the documented rule and per FIELD, never sent unbounded and never with one long field crowding the others out.
6. Invoking an action writes NOTHING — asserted against a row-count snapshot of every table the action could reach, not against the entry alone.
7. An accepted suggestion goes through the ordinary validated write path and fails validation exactly as a typed value would.
8. An accepted suggestion marks the field machine-assisted and is audited as an acceptance, separately from the invocation — 'a model proposed this' and 'a person chose it' are different facts.
9. An unknown action key is a 404, and an action the operator lacks the capability for is a 403 — checked per action rather than by one blanket gate.
10. The kill switch stops every action at once, asserted by invocation count; the per-actor rate limit refuses one operator and leaves another working.
11. A source in another organisation, or restricted to roles the operator lacks, never reaches a vendor at all.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.85 — The order desk `effort:L` · deps: T30.6

**Goal / why:** Building an order from the back office (M39). A draft is a real order in a non-customer-visible state, priced by the SAME composition pipeline the storefront is priced by, holding its pieces through the same reservation machinery, and dying — by the operator's hand or by the expiry sweep — releasing everything it held.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/orders.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/orders/drafts`
- [ ] `GET /admin/orders/drafts/{id}`
- [ ] `POST /admin/orders/drafts/{id}/abandon`
- [ ] `PUT /admin/orders/drafts/{id}/address`
- [ ] `POST /admin/orders/drafts/{id}/finalise`
- [ ] `POST /admin/orders/drafts/{id}/lines`
- [ ] `DELETE /admin/orders/drafts/{id}/lines/{lineId}`
- [ ] `PUT /admin/orders/drafts/{id}/shipping`
- [ ] `GET /admin/orders/drafts/{id}/shipping-options`
- [ ] `POST /admin/orders/drafts/customers`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A draft is invisible on every customer-facing order surface — list, detail, invoice, cancel, withdraw and the guest lookup — because they all compose one `customerVisible` predicate rather than each excluding drafts by name.
2. Opening a draft is all-or-nothing: a piece taken by someone else a moment earlier rolls the order row back with it, leaving no half-built draft holding half a basket.
3. A draft carries a `DRAFT-` number, never one from the shop's own sequence — an abandoned draft must not leave a permanent gap an accountant reads as a deleted order.
4. Abandoning a draft releases every hold through the workflow's own edge, so the release is the same effect a cancelled checkout runs rather than a second implementation of it.
5. The expiry sweep is idempotent and takes drafts BEFORE raw holds: sweeping holds first would free the pieces and leave the draft still standing, holding nothing.
6. The desk is its own permission resource: reading and fulfilling an order a customer placed is one right, composing one at a price nobody has published is another.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.86 — The order desk's lookups `effort:M` · deps: T30.6

**Goal / why:** Finding a piece, a customer and that customer's addresses from the desk (M39 T39.1d). Split from T30.85 because the scenario class is different in kind and because the two together overran the cap: composing an order is about money and stock, and this is about a PII search surface — bounded, thin, logged, and rate-limited.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/orders.routes.ts` · `src/routes/admin/reservations.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/orders/drafts/lookup/customers`
- [ ] `GET /admin/orders/drafts/lookup/customers/{userId}/addresses`
- [ ] `GET /admin/orders/drafts/lookup/pieces`
- [ ] `GET /admin/reservations/`
- [ ] `POST /admin/reservations/{id}/convert`
- [ ] `POST /admin/reservations/{id}/extend`
- [ ] `POST /admin/reservations/{id}/release`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A one-character query is refused rather than answered: below a minimum length a search is a table scan with extra steps, and an unbounded customer search is an export tool.
2. The customer response carries the declared fields and nothing else — asserted by relaxing `additionalProperties` and watching a leaked field appear by name, so the SCHEMA is proved to be the control rather than the select list.
3. Every customer search is audited with the actor and the query, unconditionally and before the reply: a search that returned nothing is still a search of the customer database, and it leaves no other trace.
4. A piece that cannot be sold comes back MARKED, never hidden — hiding it answers the operator's question with silence — and never silently addable.
5. An unpublished entry is ABSENT rather than refused without `order_desk.unpublished.create`: an operator who may not sell it has no business knowing it exists.
6. The address list answers identically for a customer with no addresses and one who does not exist, so it cannot be used to ask whether an account exists.
7. Both searches are rate-limited per operator, the customer one more tightly than the piece one.
8. The hold list never carries the guest cart TOKEN, which is a bearer credential for that cart: the holder is named by who they are — a customer, a guest, or the draft an operator is building — and the holder shape is closed so a future `cart` object cannot arrive by accident.
9. A hold whose cart was deleted still lists, marked orphaned: its `cartId` is nulled by design and it still expires, so dropping it would leave a held piece nobody can explain.
10. "Active" means active AND not past its time — a hold whose expiry has passed but whose sweep has not run is not something an operator should be told is still held.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.87 — Operator judgement at the order desk `effort:L` · deps: T30.6

**Goal / why:** Everything at the desk where an OPERATOR'S JUDGEMENT is written onto an order, as opposed to what is on it (M39 T39.2, T39.3, T39.1h, T39.1i): a code, a line typed in at an amount they chose, a discount nobody published, a price frozen against the catalogue, a date that is not today, a customer who will hear nothing. Split from T30.85 because the scenario class is different — every endpoint here replaces something the shop published with something a person decided, and every one of them is capability-gated, reasoned and attributed or it is a fraud path.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/orders.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `PUT /admin/orders/drafts/{id}/adjustment`
- [ ] `DELETE /admin/orders/drafts/{id}/adjustment`
- [ ] `POST /admin/orders/drafts/{id}/coupons`
- [ ] `DELETE /admin/orders/drafts/{id}/coupons/{code}`
- [ ] `POST /admin/orders/drafts/{id}/free-lines`
- [ ] `PUT /admin/orders/drafts/{id}/lines/{lineId}/price`
- [ ] `PUT /admin/orders/drafts/{id}/price-lock`
- [ ] `PUT /admin/orders/drafts/{id}/provenance`
- [ ] `PUT /admin/orders/drafts/{id}/suppression`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A free line's tax class is MANDATORY, with no default and no fallback: the refused precedent is a `has_tax` boolean, which cannot express a reduced rate, an exemption, a reverse charge or an export.
2. A tax class that exists but has no rate where the order is taxed is refused — it would otherwise compose without complaint and charge the default rate, which is exactly the shape of #550.
3. A NEGATIVE free line is refused. A minus line as a discount complicates refunds, credit notes and every report that sums a column; the order-level adjustment is the right instrument.
4. A free line creates no stock movement, no reservation, no shipment item and no fulfilment obligation — asserted by inspecting each, not by reasoning about it.
5. A free line is taxed by the same place-of-supply rules as a catalogue line of the same `kind`, asserted per treatment rather than on a representative sample.
6. Every free line carries a reason, and one above the shop's configured bound additionally requires a distinct capability and records who exceeded it — so "what did we wave through this month" is a query.
7. The bounds are never absent: a shop that has never opened the panel is still bounded, because the code default is the floor rather than "no limit".
8. A code applied at the desk takes off exactly what it takes off a cart, because both go through one evaluator over a `CouponSubject` rather than two implementations that agree today.
9. Backdating is bounded by a setting, refused outright for a FUTURE date, and audited with the from AND the to — `created_at` never moves, and a report keyed on the effective date has to agree with the paperwork it supports.
10. Suppression silences the CUSTOMER and not the ops copies, and is enforced in the notify effect rather than at each caller — the promise made was "this customer hears nothing about this order", which has to hold for a transition somebody adds next year.
11. The price lock freezes the PRICES, not the arithmetic: tax, shipping and the totals still recompute against the frozen figures, and a NEW line still takes the current catalogue price.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.88 — Paying an order somebody else built `effort:L` · deps: T30.6

**Goal / why:** Assisted-sale payment (M39 T39.5): a link the customer pays through, and money an operator received by other means. The only PUBLIC endpoint in the milestone and the only bearer capability against money in the codebase, so its scenario class is enumeration and disclosure rather than composition — what a stranger with the URL can see, what a stranger without it can learn, and whether either can be told apart from the other.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/orders.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/orders/{id}/payment-links`
- [ ] `POST /admin/orders/{id}/payment-links`
- [ ] `DELETE /admin/orders/{id}/payment-links/{linkId}`
- [ ] `POST /admin/orders/{id}/payments`
- [ ] `POST /admin/orders/{id}/payments/returns`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Only a HASH of the token is stored, and the token is returned exactly once: the database never holds anything a person could pay with.
2. Every refusal is the SAME refusal — a wrong token, an expired one, a revoked one and one whose amount has moved are indistinguishable, because 404-for-missing and 410-for-expired together tell an enumerator which orders exist.
3. A link-paid order settles identically to a storefront one — same transition, same effects, same event sequence — because the link's only job was to prove the bearer may pay THIS order.
4. The amount binding is a COMPARISON at use, not an invalidation call every amount-changing path must remember: a path nobody has written yet cannot forget to call something that is never called. Asserted per amount-changing path.
5. Recording a payment is idempotent by a unique key, refuses more than is owed, and settles through the same `driveOrderToPaid` a webhook drives rather than writing `payment_status`.
6. `order_desk.payments.create` is held by no seeded role that builds drafts: the person who composes an order must not also be the person whose word marks it paid.
7. `paid_cents` is DERIVED from the confirmed transactions and recomputed, never incremented — and a reconciliation command reports drift rather than silently repairing it.
8. No card data is accepted, transmitted or stored on any path here.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.89 — Editing an order that already exists `effort:L` · deps: T30.6

**Goal / why:** Changing an order after it was placed (M39 T39.1j) — the hard half of "create and edit". Its own bundle because it is the only surface in the milestone that edits a SETTLED financial record, and the scenario class is what an edit is allowed to touch and what it must never do on its own.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 4 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/orders.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `PUT /admin/orders/{id}/address`
- [ ] `GET /admin/orders/{id}/edit-policy`
- [ ] `POST /admin/orders/{id}/lines`
- [ ] `DELETE /admin/orders/{id}/lines/{lineId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The policy is derived from the state's FLAGS (`paid`, `fulfilled`, `stockCommitted`), never from its key — proved by inventing a state in a test and watching the policy follow its flags, because a switch on keys silently has no opinion about a shop's own state.
2. NO EDIT EVER MOVES MONEY. What is owed and what is refundable are both DERIVED from the totals and what has been received; there is no column either could be written to, so an implicit refund is not something a future path could do by accident.
3. An amount-changing edit is REFUSED once an invoice has been issued, and the refusal is explicit rather than an omission: the credit-note path is M40's, and a blocked operator is better than an invoice that no longer matches its order.
4. Lines are frozen once the state says the goods are fulfilled — an order whose lines disagree with what was shipped is a dispute waiting to be had.
5. Adding a line to a stock-committed order marks the piece sold through the same movement path a settled order uses, and removing one returns it; stock reconciles either way.
6. Every edit notifies the customer unless the order was suppressed (T39.1h), and the audit row carries the field-level diff plus what the change left owing in each direction.
7. An order in a state the workflow no longer knows is not editable at all: the flags that would decide are gone, and guessing would be worse than refusing.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.100 — The broken-link queue and redirects `effort:M` · deps: T30.6

**Goal / why:** The collected 404s an operator works through, and the redirects they become (M47 T47.1a, T47.1b). Two halves of one job, in one bundle because the action that joins them — turn this collected 404 into a redirect — crosses both. The scenario class is not CRUD: for the collector it is what it REFUSES to do (aggregate rather than log, store nothing about the visitor, stay bounded, never make the 404 wait), and for redirects it is the OPEN-REDIRECT surface, the highest-risk thing in this milestone.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/links.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/links/not-found`
- [ ] `POST /admin/links/not-found/{id}/dismiss`
- [ ] `POST /admin/links/not-found/{id}/redirect`
- [ ] `POST /admin/links/not-found/{id}/restore`
- [ ] `GET /admin/links/redirects`
- [ ] `POST /admin/links/redirects`
- [ ] `GET /admin/links/redirects/{id}`
- [ ] `PATCH /admin/links/redirects/{id}`
- [ ] `DELETE /admin/links/redirects/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. One row per NORMALISED path with a counter — a thousand requests to one dead URL are one row that says a thousand, never a thousand rows.
2. No address and no user agent is stored, asserted against a request carrying both AND against the schema, so a column added later fails rather than leaks. The referrer IS kept: it is a page, not a person.
3. The table stays bounded under a flood of distinct paths, and eviction takes the least-hit rows first, so the broken link an operator actually wants survives a scanner's output.
4. A dismissal is never evicted ahead of an ordinary row — it is an operator decision, and losing it would let the path return as fresh on the scanner's next pass.
5. The 404 is answered without waiting for the write, proved by making the write slow rather than by reading the code; and a collector that cannot write still serves a well-formed 404 rather than a 500.
6. A dismissed path stays out of the queue on its next hit, and comes back only when the instance has configured it to.
7. The full open-redirect evasion corpus is refused at SAVE — protocol-relative, backslash, userinfo, tab/newline, percent-encoded and non-navigable schemes — driven through the ROUTE rather than only through the validator: a validator nothing calls does nothing. The same corpus is refused on UPDATE, which is the path people forget.
8. An external host is refused unless it is on the allow-list, and the allow-list is a SETTING rather than a field on this form: extending it is the actual open-redirect lever and belongs with settings administration, not with the person who edits pages.
9. A status code other than 301 or 302 is refused at three layers — the schema, the service and a database CHECK — so an out-of-band write cannot invent a 307 that would change the request method on every hit.
10. The source is normalised by the SAME function the collector keys on, which is what makes turning a collected 404 into a redirect match the traffic that was actually arriving.
11. Building a redirect from a collected URL dismisses that URL in the same action — and does NOT dismiss it when the redirect is refused, because a path that leaves the queue without being fixed is the worst outcome here.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.101 — Short links, and measuring them without tracking `effort:M` · deps: T30.6

**Goal / why:** Short links (M47 T47.2a, T47.2b) — the admin surface and the public follow. Its own bundle rather than part of T30.100 because the scenario class is different in kind: for redirects it is the open-redirect corpus, and here it is ENUMERATION and DISCLOSURE. A short link to something unpublished is a bearer capability, and the two questions are what a key's length tells a stranger about the target, and what the system records about the person who followed it.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/links.routes.ts` · `src/routes/seo/short-link.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /s/{key}`
- [ ] `GET /admin/links/short-links`
- [ ] `POST /admin/links/short-links`
- [ ] `GET /admin/links/short-links/{id}`
- [ ] `PATCH /admin/links/short-links/{id}`
- [ ] `DELETE /admin/links/short-links/{id}`
- [ ] `GET /admin/links/short-links/{id}/clicks`
- [ ] `GET /admin/links/short-links/{id}/qr`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The key's ENTROPY follows the target's visibility: a published page gets a short, printable key and anything else gets 130 bits. This is the classic short-link leak — a six-character code in front of a draft is a walkable directory of everything the business is about to announce.
2. An operator cannot hand-pick a short key for a non-public target, so the entropy rule is not one form field away from being switched off by somebody who does not know that is what they are doing.
3. Every refusal is the SAME refusal — a disabled link, an expired one, a deleted target and a key that never existed are byte-identical, because telling them apart is how a key space gets enumerated.
4. The URL target is validated by the SAME function and the SAME allow-list a redirect uses, and the test drives the SAME evasion corpus: if a short link needed a different corpus, the constraint had been implemented twice.
5. An operator-chosen key can never shadow a route. The reserved list is asserted against the ACTUAL routing table, so a route added next year cannot be shadowed by a link made this year.
6. Measurement is a lifetime total and a per-DAY bucket, and NOTHING per visitor: no address, no user agent, no browser, no OS — asserted against a request carrying all four AND against the schema, so a column added later fails rather than leaks. A thousand clicks are one row that says a thousand.
7. The redirect is served without waiting for the count, and it is a 302 rather than a 301: a cached permanent redirect would make an expiry unenforceable and would stop the count counting after each browser's first visit.
8. A deleted target makes the link stop RESOLVING rather than disappear — somebody printed that code on a box and needs to see that it is broken.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.102 — The sitemap and robots `effort:M` · deps: T30.6

**Goal / why:** Everything the site tells a crawler (M47 T47.4a–c, plus the pre-existing SEO reads). The scenario class is DISCLOSURE and AGREEMENT: a sitemap that lists a restricted URL discloses it permanently to everyone, and two formats that can disagree will eventually disagree about exactly that.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 3 · lane L1 public-read · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/seo/seo.routes.ts` · `src/routes/seo/sitemap-documents.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /seo/canonical`
- [ ] `GET /seo/robots`
- [ ] `GET /seo/site`
- [ ] `GET /seo/sitemap`
- [ ] `GET /seo/sitemap-{locale}-{index}.xml`
- [ ] `GET /seo/sitemap.html`
- [ ] `GET /seo/sitemap.xml`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A restricted URL is absent from BOTH formats, proved by driving ONE corpus through each against ONE shared exclusion predicate. Two filters that agree today are two filters that drift, and the one that drifts is the one nobody reads.
2. The XML and the HTML contain the SAME URL set, compared as sets and parsed back out of the RENDERED documents — comparing two derivations of one array would be trivially equal and would prove nothing.
3. The entitlement hook (M48 T48.2) EXISTS and excludes, even though M48 has not landed: an absent hook is one M48 has to remember to add, and forgetting it is the disclosure.
4. The sitemap is served from materialised shards, and a MISS builds exactly the one missing shard rather than the whole site — a cold instance answers correctly instead of 404ing until a job has run.
5. A hundred content changes inside the debounce window produce ONE regeneration, counted by counting rebuilds rather than by timing anything.
6. Splitting happens at the protocol's 50,000 limit, no URL is lost or duplicated at a shard boundary, and every shard the index names is one the server actually serves.
7. A locale with no sister emits NO alternate link rather than a guessed one — a broken alternate is worse than an absent one, because a crawler follows it.
8. A routable content type publishing entries that no contributor covers is DETECTED, because the failure being fixed is that nothing says so.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L1 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.95 — Notification route ordering `effort:M` · deps: T30.6

**Goal / why:** A route is a LIST since M41 T41.2a — a primary and its fallbacks, each an existing configured channel — so it needs an append, a remove and a reorder. The scenario class is ORDER: what the list means, what a partial write does to it, and whether two operators reordering at once can leave it inconsistent.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 3 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` and 2 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/notification-events.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `PUT /admin/notifications/events/{key}/channels/{channelKind}/order`
- [ ] `POST /admin/notifications/events/{key}/channels/{channelKind}/steps`
- [ ] `DELETE /admin/notifications/events/{key}/route-steps/{stepId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The order is stable across reads and decides which gateway is attempted first — asserted by triggering the event with both orderings and counting provider invocations, never by reading the rows back.
2. A reorder supplies the WHOLE list; a partial one is refused rather than guessed at, because a guess about the steps an operator did not mention is wrong the first time two people reorder at once.
3. Position 0 is the primary and is not removable — a route whose first step is at position 1 reads as a fallback with nothing in front of it. Disabling it is the operation, and it is a different endpoint.
4. A step bound to a channel of the WRONG KIND is refused at save: routing chooses the kind, and a route step naming an SMS gateway under an email route could only fail at send.
5. Every mutation is audited with the resulting order, because the next message uses it without a restart — there is no deploy record to read instead, and a routing change decides what a message costs.
6. Adding the same channel twice is refused: a duplicate step is a message offered to one gateway twice before it reaches the fallback that would have worked.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.96 — The in-app inbox and push devices `effort:M` · deps: T30.6

**Goal / why:** A person's own notifications, and the browsers they may be pushed to (M41 T41.3c, T41.1f). The scenario class is OWNERSHIP: every read is scoped by the authenticated user in the query rather than filtered after it, and there is deliberately no route parameter naming a person. The push half adds a second class — a registration whose keys are a capability to reach a device.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/inbox.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/inbox`
- [ ] `POST /me/inbox/{id}/read`
- [ ] `POST /me/inbox/read-all`
- [ ] `GET /me/inbox/unread-count`
- [ ] `GET /me/push-devices`
- [ ] `POST /me/push-devices`
- [ ] `DELETE /me/push-devices/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A second account's session sees none of the first's notifications and cannot mark one read — asserted with a real second user, not by inspecting the where clause.
2. The unread count is served by the existing `(user_id, read_at, created_at)` index, asserted against the query plan rather than by timing it.
3. Mark-one and mark-all are idempotent, and mark-all touches only the caller's rows: a second account's unread count is unchanged after the first marks everything read.
4. Marking a notification that belongs to somebody else answers 404 and not 403 — telling a caller an id exists but is not theirs is how an inbox is enumerated.
5. No endpoint returns a push endpoint URL or either browser key: they are secret-boxed at rest and the device list serves a label and two dates. Asserted by scanning the response payload.
6. A subscription already registered to another account is REFUSED rather than reassigned — silently moving it would send the first person's notifications to the second.
7. Registration is rate-limited: the endpoint is a client-supplied string and each distinct one is a row, so without a ceiling a loop is an unbounded table.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.90 — Customer returns — raising, following and withdrawing one `effort:M` · deps: T30.6

**Goal / why:** What a customer may do about a return (M40 T40.1c). The scenario class is OWNERSHIP and ELIGIBILITY: whose order this is, whether the reason's window is open, whether the reason demands evidence, and whether the same item is already coming back on another claim. Every refusal is keyed and carries the deadline as a parameter, because the storefront renders it.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/order/claim.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/orders/{id}/claims`
- [ ] `POST /me/orders/{id}/claims`
- [ ] `POST /me/orders/{id}/claims/evidence`
- [ ] `GET /me/returns/{id}`
- [ ] `POST /me/returns/{id}/cancel`
- [ ] `GET /me/returns/reasons`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Another customer's order is a 404 on every endpoint here — never a 403, which would confirm the order exists.
2. The window is computed from the DELIVERY EVENT and frozen onto the claim at raise time, so an owner shortening the reason's window afterwards cannot re-litigate a claim already accepted.
3. A reason with no deadline (authenticity) is accepted whether or not the order was ever delivered; a reason with one is refused before delivery with its own key.
4. A reason that requires evidence refuses a claim carrying none, before anything is written.
5. Claiming the same line twice is a keyed conflict naming the item; a claim cancelled earlier does not block a new one.
6. Claiming more than the ordered quantity of a line is refused.
7. Cancelling is possible only while the claim is still raised, and the refusal names the state it has moved to.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.91 — The operator return queue — receive, inspect, decide, finalise `effort:M` · deps: T30.6

**Goal / why:** Working a return (M40 T40.1d). The scenario class is DECISION INTEGRITY: three statements kept apart, a decision that cannot be made twice, and a finalisation that cannot happen while any item is undecided. Gated on `claims.*` rather than `orders.*` — dispatching a parcel and deciding to refund one are different jobs.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` and 5 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/claims.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/claims/`
- [ ] `POST /admin/claims/`
- [ ] `GET /admin/claims/{id}`
- [ ] `POST /admin/claims/{id}/decide`
- [ ] `POST /admin/claims/{id}/inspect`
- [ ] `POST /admin/claims/{id}/transition`
- [ ] `GET /admin/claims/reasons`
- [ ] `POST /admin/claims/reasons`
- [ ] `PATCH /admin/claims/reasons/{key}`
- [ ] `DELETE /admin/claims/reasons/{key}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The customer's claimed reason, the inspector's finding and the rejection reason are three separate fields, and all three are readable after finalisation.
2. A decision on an already-decided item is REFUSED rather than overwritten — re-deciding after the effects have run would restock or refund twice.
3. Finalising is refused while any item is PENDING, and the refusal NAMES the undecided item rather than saying that one exists.
4. Rejecting an item without a reason is refused: the reason travels to the customer, and a refusal without one is the worst message to receive.
5. An operator without `claims.process` gets a 403 on the queue and on every decision endpoint.
6. The queue filters by state, reason and AGE, and is paginated with a total that describes the same set as the page.
7. Every inspection and every decision writes a change record naming the actor, the item and what moved — captured in the same transaction as the write, so a rolled-back decision leaves no history claiming it happened.
8. A claim an operator opens (D6 of #1470) holds the customer's own rules less the evidence, is the customer's, and is never opened on another organisation's order.
9. A reason's rules are the owner's: a reference-data sync does not put them back, and one a claim names or the core ships is refused deletion.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.92 — Customer fiscal documents — invoices and their credit notes `effort:S` · deps: T30.6

**Goal / why:** What a customer can retrieve of their own fiscal record (M40 T40.2e, T40.3a). The scenario class is IMMUTABILITY OVER TIME: the endpoint returns what was ISSUED, not what today's code would compute, and a credit note appears beside the invoice it corrects.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L2 storefront-commerce · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/order/order.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/orders/{id}/documents`
- [ ] `GET /me/orders/{id}/documents/{documentId}/pdf`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Another customer's order is a 404, asserted with a second customer's id.
2. Changing the legal entity, the tax rates, the customer's address and the product titles leaves every stored document unmoved.
3. A credit note names the invoice it reverses by NUMBER, so a customer can see which document was corrected.
4. An order with no stored document still answers — that is the backfill's insufficiency list and any instance that has not backfilled — rather than 500ing.
5. The seller's registration numbers are NOT in the customer's copy: they are the instance's own detail and serve no purpose the customer has.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.110 — The export engine: what may be taken, and by whom `effort:M` · deps: T30.6

**Goal / why:** The generic export surface (M42 T42.1c–T42.1e): the catalogue of what this operator may take, requesting one, polling it, stopping it, and collecting the file. The scenario class is DISCLOSURE — an export is the largest thing this system can hand out in one action — and every interesting case is a SILENT failure: a file with more rows than the requester could have listed, a file with fewer columns than they asked for, and a link that works for the wrong person.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 8 endpoints. Every one already has a scenario document. 8 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/exports.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/exports/`
- [ ] `POST /admin/exports/`
- [ ] `GET /admin/exports/download/{token}`
- [ ] `GET /admin/exports/jobs`
- [ ] `GET /admin/exports/jobs/{id}`
- [ ] `POST /admin/exports/jobs/{id}/cancel`
- [ ] `GET /admin/exports/jobs/{id}/download`
- [ ] `GET /admin/exports/quota`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The exported rows are exactly the rows the requester could have LISTED, asserted BY ROW COUNT for record-level and organisation scope — not by content sampling, because an over-broad export looks entirely correct until somebody counts it.
2. The scope comes from the LIST permission rather than the export one: an operator holding `users.list:own` and a broader `users.export` gets their own rows, not everybody's.
3. Naming a column that identifies a person without the second capability is REFUSED, never silently dropped — an operator who believes they exported addresses and did not will act on incomplete data.
4. Omitting `columns` is not a request for the personal ones: the default yields what the caller may take, so the ordinary export still works for the majority who hold only the base permission.
5. Taking a personal column requires a stated reason and records it in its own audit entry; supplying a reason where none is required is refused rather than stored and ignored.
6. The download link is bound to the REQUESTER: the same link presented by another operator is refused, which is the whole difference between a signed link and a long one.
7. The token is stored HASHED, so a leaked row — a database backup, or an export of the transfer table itself — cannot fetch anybody's file.
8. An expired link says the file EXPIRED rather than that it never existed, while every other refusal — wrong operator, failed job, token that never was — is byte-identical, because telling those apart is how a token space gets probed.
9. A failed or cancelled export leaves NOTHING downloadable: no object is written until the file is complete, so there is no partial file for a token check to serve.
10. Cancelling stops the job within one batch and answers 200 with `cancelled: false` for a job that had already finished — an idempotent retry is not an error.
11. Progress is bounded in frequency, asserted by counting writes over a large job rather than by watching the number move: per-row progress turns an export into a write storm against its own row.
12. The audit carries the row count and the personal-column flag and NO exported values, asserted against an export of a recognisably unique value.
13. M56 T56.5 (#379) — the quota read answers the CALLER's own figure with no extra permission, and another operator's only for a caller holding `supervision.list`; naming somebody else without it is a 403, never a quiet substitution of the caller's own number.
14. The quota figure is CUMULATIVE across the period's completed exports, so ten exports of 1,100 rows cross a 10,000 threshold and one of 900 does not — the per-export reading is the one an extraction walks around.
15. Only READY jobs count: a cancelled or failed export disclosed nothing, and a run that produced no file must not push anybody over a threshold.
16. The window is ROLLING back from now rather than a calendar month, asserted at the boundary — a calendar reset is a date somebody can wait for.
17. Crossing the threshold does NOT refuse the export: the job still reaches READY, the file is still written and the operator still collects it. This is the owner's ruling and it is the assertion a later 'improvement' would break.
18. The organisation reach still applies under the supervision gate: a supervisor with an own-org grant asking about an operator in another company gets zero, which is the same answer as an id that does not exist.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.111 — The import surface: what a file will do, and what it did `effort:S` · deps: T30.6

**Goal / why:** The generic import surface (M42 T42.2b–T42.2f), beginning with the touched-record ledger: which records one import created or changed, and which line of the operator's file caused each. The scenario class is AFTER THE FACT — every other import surface is asked before or during, and this one is asked when something already looks wrong. Its failures are quiet by nature: a ledger that over-reports makes a clean import look destructive, and one that under-reports makes a destructive one look clean.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/imports.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/imports/`
- [ ] `POST /admin/imports/{key}`
- [ ] `GET /admin/imports/{key}/template`
- [ ] `POST /admin/imports/jobs/{id}/apply`
- [ ] `GET /admin/imports/jobs/{id}/failures`
- [ ] `POST /admin/imports/jobs/{id}/preview`
- [ ] `GET /admin/imports/jobs/{id}/records`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A row the import SKIPPED — matched a record already holding the same values — is absent from the ledger, because recording it would record an intent to change rather than a change; asserted by re-uploading an unmodified file and expecting an empty ledger rather than a full one.
2. Create and update are distinguished, because reversal differs: undoing a create deletes a row, and undoing an update needs values only the change history holds.
3. The ledger of somebody else’s job is a 404 on the JOB, not an empty page — an empty page tells the caller the id was real.
4. Pagination is keyset and the cursor is opaque: an offset page over the twenty thousand rows a large import produces is the first thing that stops being answerable, and a `total` here would be a count(*) over that table on every page.
5. The ledger survives the seven-day purge of the row errors beside it, because it holds a model name and a record id rather than any line of the uploaded file — asserted, so the two retention classes cannot be quietly unified later.
6. The upload is bounded by the `import_file` policy BEFORE anything parses it, and a rejection writes no object anywhere — asserted by counting stored objects after each refusal, not by reading the error.
7. A decompression bomb is refused WITHOUT being expanded, proven by making the ratio limit the only thing that changes between a refusal and a successful read of the same archive.
8. The upload endpoint is rate-limited per operator: it is the one route that takes a file from a human and writes production data, and an unbounded one is a parser fed malformed archives in a loop.
9. A preview token confirms exactly ONE apply: presenting it twice is refused, so a retry cannot re-run a file against data the preview no longer describes.
10. Omitting `mode` on apply gives all-or-nothing rather than the faster option — the safer of the two is what an operator who did not think about it gets.
11. The template (M57 T57.2) is GENERATED from the importer definition, so the case that matters is a template an importer PARSES — no extra column, no missing one — rather than two header arrays agreeing; and an importer the caller may not run is a 404 identical to an unknown key, because the catalogue answers by omission and a 403 beside that absence would confirm what was kept from them.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.115 — Public content engagement: reacting to an entry `effort:S` · deps: T30.6

**Goal / why:** What a signed-in visitor may DO to a content list, and what the list will TELL an anonymous one about itself (M44 T44.2b, T44.6d). The scenario class is CONFIGURED SURFACE + AUDIENCE: whether the endpoint exists at all is a per-content-type decision, whether a negative value exists is a second one, every action needs an account (D44.4) — and the discovery document must not name a filter it would refuse.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L1 public-read · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/content/content.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /content/{typeKey}/{slug}/react`
- [ ] `GET /content/{typeKey}/filters`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A content type with reactions disabled answers 404 rather than 403 — a 403 would confirm the surface exists, which is a configuration a caller has no business enumerating.
2. A negative value against a type that does not offer one is refused with its own key and writes NOTHING — asserted by reading the table back, because a silent clamp to zero would look identical from the status code.
3. An anonymous caller is 401 whatever the body, including a missing one (D44.4: engagement is an action of an account).
4. Reacting twice replaces rather than duplicates, and the aggregate on the entry agrees with the rows it summarises after concurrent writes — the cached-counter race is the defect this milestone exists to not repeat.
5. A signed-in read of the same entry carries `engagement.reactions.mine` and `Cache-Control: private`; an anonymous one carries `mine: null` and `public, max-age=60`. Serving one visitor's own reaction to the next is the failure the header prevents.
6. Exceeding the configured per-account rate limit is a 429, and the limit comes from the setting rather than a constant — asserted by changing it.
7. `GET /content/{typeKey}/filters` lists ONLY public filters — asserted per admin-only filter by name, since a single spot-check would pass while one leaked — and its shape is M35 T35.3's metadata envelope so a client reads one shape for fields and for filters.
8. A surface a public caller may not ask about is refused rather than answered with an empty list, which would still confirm the surface exists.
9. A filter registered as public appears in discovery with no route change, which is what makes the registry worth having.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L1 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.116 — Editorial structure: pinning a piece, placing it in a tree, and restoring it `effort:S` · deps: T30.6

**Goal / why:** Pinning, unpinning and placing an entry in its type's tree (M44 T44.4a, T44.5a), and putting a deleted one back (#1103). The scenario class is WRITES THAT REACH BEYOND THE ROW THEY NAME: a pin applies to every locale of a piece, a move applies to a whole subtree, a restore takes names and a place in the tree back from whatever holds them now — and every response says what went with it.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 5 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` and 1 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/content-entries.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `PUT /admin/entries/{id}/parent`
- [ ] `POST /admin/entries/{id}/pin`
- [ ] `DELETE /admin/entries/{id}/pin`
- [ ] `POST /admin/entries/{id}/restore`
- [ ] `GET /admin/entries/filters`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Pinning an article that exists in three locales pins all three — asserted by reading the sisters back, and the response's `affected` says three.
2. The response and the change history both name the actor, the time and the pin's own order, which is separate from `sortOrder` and does not disturb it.
3. An expiry in the past is refused, and one beyond the documented cap is refused naming the cap — a pin nobody meant to set for a century.
4. A content type with pinning disabled refuses the endpoint, so an instance that does not want editorial ordering does not quietly have it.
5. An operator without `content.*.publish` is 403 on both endpoints.
6. After the schedule sweep runs past a pin's expiry the entry returns to ordinary ordering, and running the sweep again changes nothing.
7. A parent that would close a loop is refused at ANY chain length, not only at two nodes — the length that passes a naive implementation.
8. A parent in another content type or another language is refused, and so is one that would take the tree past the type's depth cap, which names the cap.
9. Moving a hub moves its whole subtree: every descendant's path is right afterwards, the response says how many rows moved, and it is ONE statement rather than one per node.
10. Where the type composes URLs, moving a parent writes redirects for every descendant whose URL changed — through M47's machinery (D47.3), so chains collapse and no rule shadows the new path.
11. A type without a hierarchy refuses a parent outright, so a flat type cannot acquire a tree by accident.
12. `GET /admin/entries/filters` lists BOTH public and admin-only filters, each marked, so the panel renders the distinction rather than inferring it — and using an admin-only one on the public list is REFUSED with its own key rather than ignored.
13. Restoring a deleted entry whose slug was taken meanwhile brings it back under `<slug>-2` as a DRAFT, and the answer names the name it came back under; a live entry is a 409 and another organisation's is a 404 (#1103).

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.120 — Membership plans — what is sold, and what it unlocks `effort:M` · deps: T30.6

**Goal / why:** The plan catalogue (M48 T48.1a). The scenario class is DECLARATION INTEGRITY: a plan is a promise about access and about money, and every way of writing one that would make the promise unkeepable is refused at the edge, in the service and in the database. The three volume models are the axis — each is asserted with the columns it FORBIDS as well as the ones it requires, because inferring the mode from nullability is the shortcut that passes a happy-path test and fails every later query.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` and 4 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/membership-plans.routes.ts` · `src/routes/membership/public-plans.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /membership/plans`
- [ ] `GET /admin/membership-plans/`
- [ ] `POST /admin/membership-plans/`
- [ ] `GET /admin/membership-plans/{id}`
- [ ] `PATCH /admin/membership-plans/{id}`
- [ ] `DELETE /admin/membership-plans/{id}`
- [ ] `GET /admin/membership-plans/categories`
- [ ] `POST /admin/membership-plans/categories`
- [ ] `DELETE /admin/membership-plans/categories/{id}`
- [ ] `GET /admin/membership-plans/entitlements`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Each of TIME, QUOTA and BOTH is expressible, and a plan carrying columns its mode forbids is refused — a quota on a TIME plan is a 422 naming the field, not a silently dropped column.
2. The same contradiction is refused by the DATABASE when written around the service, because a seed, an import and a fixture do not come through this route.
3. An allowance is a whole number in a declared unit: a fractional amount and an amount with no unit are both refused.
4. A plan naming an entitlement no read path checks is refused, and the response NAMES the offending key rather than saying the set is invalid.
5. There is no price, currency or discount column on a plan — asserted over the table's columns, so it keeps holding when somebody later adds one “just for display”.
6. An invite-only plan is absent from the public list and present for an operator; an inactive one is absent from both.
7. The public shelf (`GET /membership/plans`, #1043) serves the SHOPPER's projection and not the operator's: the shop's entitlement keys, its customer-group id and its category ids are absent from the body. The narrowing is asserted where it happens — on the rows the query handed back — because an assertion on the response alone passes a post-filter, which is a different system: an unlisted plan's name in this process is a name a log can leak.
8. A category with plans on it cannot be deleted — the one-active-membership-per-category rule is checked against it.
9. A plan pointing at another organisation's category is a 404, never a 403 that would confirm the category exists.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.121 — The customer's own membership — state, renewal and the stored card `effort:M` · deps: T30.6

**Goal / why:** What a member can see and control of their own membership (M48 T48.1b AC4, T48.4c). The scenario class is OWNERSHIP ON A MONEY SURFACE: every endpoint here is addressed by a subscription id, and every one of them must refuse another customer's id identically to one that does not exist. Automatic billing a customer cannot see or stop is what generates chargebacks, so the read side is as load-bearing as the write side.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L2 storefront-commerce · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/me-memberships.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/memberships`
- [ ] `GET /me/memberships/{id}`
- [ ] `POST /me/memberships/{id}/auto-renew`
- [ ] `POST /me/memberships/{id}/card`
- [ ] `GET /me/memberships/{id}/next-charge`
- [ ] `GET /me/memberships/{id}/renewals/{cycleNumber}/invoice`
- [ ] `GET /me/payment-cards`
- [ ] `POST /me/payment-cards`
- [ ] `DELETE /me/payment-cards/{id}`
- [ ] `POST /me/payment-cards/setup`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Another customer's subscription id is a 404 on EVERY endpoint here, asserted per endpoint rather than once — ownership on a money surface is not a thing to assume from one example.
2. A 404 for another customer's subscription is byte-identical to the 404 for an id that does not exist, or the endpoint is an enumeration oracle.
3. Being in grace is visible and distinct from being fully active, with the date grace ends — a member must never be unable to tell which state they are in.
4. Turning auto-renewal off is NOT a cancellation: the membership runs to its paid end date and simply does not renew.
5. Turning auto-renewal off and on again before the end date produces neither a duplicate charge nor a lost period.
6. The stored card is described only as the provider describes it — brand and last four as returned, never assembled here — and no card number, expiry or security code appears in any response.
7. Replacing the mandate revokes the old provider-side token rather than merely forgetting it locally.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.125 — Scheduled report delivery — a standing disclosure with a clock on it `effort:M` · deps: T30.6

**Goal / why:** Binding a report to a cadence and an audience (M43 T43.3c). The scenario class is STANDING AUTHORITY: every other admin surface answers “may this operator do this now”, and this one answers “may this still be happening in six months”. The interesting cases are all about time passing — a creator demoted, a recipient moved, a report retired — and every one of them fails SILENTLY, by continuing to deliver a correctly-shaped file to somebody who should no longer receive it.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 7 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` and 5 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/report-schedules.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/report-schedules/`
- [ ] `POST /admin/report-schedules/`
- [ ] `GET /admin/report-schedules/{id}`
- [ ] `PUT /admin/report-schedules/{id}`
- [ ] `DELETE /admin/report-schedules/{id}`
- [ ] `PATCH /admin/report-schedules/{id}/enabled`
- [ ] `GET /admin/report-schedules/{id}/runs`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A schedule stores NOTHING about what its creator was allowed to do — asserted over the table’s columns, because a snapshotted grant is the defect this surface exists to avoid and it would look like a harmless denormalisation.
2. A creator whose report permission is removed after creation has the schedule DISABLED on its next firing, with the reason on the row and a notice sent — it does not silently keep delivering, and it does not silently stop either.
3. A recipient whose own access narrows receives nothing rather than an aggregate they could not have run themselves, and the firing records them as refused rather than reporting success.
4. A recipient is an ACCOUNT: there is no address field anywhere on this surface, asserted by attempting one, and an account that cannot run the report is refused as a recipient.
5. A firing that reaches nobody is a row with its reason and an ops notice, and the schedule keeps its cadence — a failed run must not quietly become a stopped schedule.
6. Two sweeps over the same due schedule produce ONE firing, asserted by running the sweep twice, because the claim is an insert against a unique key rather than a check-then-write.
7. Creating a schedule that delivers exactly what an existing one delivers, to exactly the same people, is refused NAMING that schedule — the same audience in a different order is the same audience.
8. The delivery LINKS an M42 export and embeds no figures, and the link works only for the recipient it was addressed to.
9. The send time is minutes past midnight in the reporting timezone, not UTC — asserted by changing `reports_timezone` and reading the next firing, since an hour’s drift is exactly what nobody attributes to the right cause.
10. A schedule for a report the caller may not run is a 404 on every endpoint here, byte-identical to the 404 for an id that does not exist.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.130 — Closing an order, and reopening one `effort:M` · deps: T30.6

**Goal / why:** The accounting boundary (M50 T50.5a, #278). Its own bundle rather than more cases on T30.50, on the precedent that bundle already sets four times over: that one is an order MOVING, this one is an order being declared finished with the period it belongs to. The scenario class is a boundary that is deliberately porous in one direction — shut to editing, open to money — and the expensive mistake is to test only the shut half and read a passing suite as proof the boundary is right.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/orders.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/orders/{id}/close`
- [ ] `POST /admin/orders/{id}/reopen`
- [ ] `GET /admin/orders/{id}/reopens`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A closed order refuses every ordinary mutation — add a line, remove a line, change the address — with an error NAMING the closure rather than a generic conflict, and each path is exercised separately because the claim is that every route reaches the same chokepoint.
2. A closed order still accepts a refund and a credit note, asserted through the refund service and through the claim path, because closing is an editing boundary and not a money one and one path passing does not prove the other.
3. Reopening requires `orders.reopen.create`: an operator holding `orders:manage` and nothing else is refused at the route gate, and an operator holding the reopen grant succeeds — both halves, since a permission nobody can hold is indistinguishable from one that works.
4. A reopen with a blank or whitespace-only reason is a 422 naming the field, and no history row is written.
5. An order closed, reopened, closed and reopened again has TWO history rows, asserted over that order’s own rows rather than a global count, and the earlier row is unchanged — the history is append-only.
6. A non-terminal order cannot be closed and the refusal names its state; a cancelled or refunded one can, since a finished order is finished whatever finished it.
7. A closed order’s figures do not move: seeding a closed order, attempting a mutation and re-running the report produces byte-identical output.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.131 — Recording who received the goods `effort:S` · deps: T30.6

**Goal / why:** The chain of custody for a sale handed over by hand (M50 T50.7, #280). One endpoint, and its own bundle because T30.50 is at the ten-endpoint cap and because the scenario class is not an order moving: it is a THIRD PARTY's name arriving on a record the customer can read. Everything interesting here is a disclosure question or an attribution question, and the expensive mistake is to test that the field round-trips and stop.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/orders.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/orders/{id}/handover`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The customer's own read of a handed-over order carries `handedOverAt` and NOT `handedOverTo`, asserted on the response body in both directions — the presence of one and the absence of the other — because a projection that drops both would pass a one-sided test.
2. The recording operator comes from the session: a body naming a different `handedOverByUserId` is rejected by the schema rather than honoured, since an attribution the caller chooses is not an attribution.
3. Recording a handover twice AMENDS it and leaves both readings in the order's change history, asserted over that order's own change records rather than a global count.
4. A backdate beyond the shop's window is refused NAMING `handedOverAt`, and the window is the desk's existing `order_backdate_max_days` — asserted by changing that one setting and watching this endpoint's answer move.
5. A future handover is refused outright rather than bounded, on the same reasoning `effectiveAt` uses: it is not a correction of when something happened.
6. A draft order refuses the handover, since an order that has not been placed cannot have been given to anybody.
7. The audit entry records that a handover was set and by whom, and does NOT copy the recipient's name into it — asserted over the entry's metadata, because the audit log is readable by more operators than hold the order's personal-data capability.
8. The recipient's name reaches a person's own data export and is erased with the order's other personal columns, and it never reaches an external provider's payload.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.132 — The customer's order tracker `effort:S` · deps: T30.6

**Goal / why:** What the shop tells a customer about their own order (M50 T50.8, #229). One endpoint, and its scenario class is almost entirely ABSENCE: the tracker is an allow-listed projection of the timeline an operator reads, so the interesting cases are the entries that must not appear and the words that must not travel. A suite that checks the happy path renders would pass against a projection that leaks every internal note.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L2 storefront-commerce · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/order/order.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/orders/{id}/tracker`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An event kind that has never existed — registered by the test itself — does not surface. This is the test that can tell an allow-list from a denylist, and a denylist passes every other case here.
2. An operator's free-text `OrderEvent.message` never reaches the response, asserted over the raw body: the projection renders from the catalogue key and there is no field on the shape that could carry it.
3. An internal note recorded on the order's timeline (`note.recorded`) is absent while the fulfilment nodes beside it are present — the two are the same table, so a filter that fired on the source rather than the kind would pass one and fail the other.
4. A caller who does not own the order gets a 404 byte-identical to the 404 for an id that never existed, and the guest lookup answers a mismatched email the same way — no enumeration oracle either side.
5. An order carrying two returns labels each entry with its own claim number, since “Return received” twice with nothing to tell them apart is worse than not showing it.
6. An order with nothing but its creation event renders as a one-entry tracker rather than erroring or returning an empty envelope.
7. The customer's order read no longer carries `events` and the operator's still does, asserted on both bodies in one test — the pair is what proves the removal was a filter and not a deletion.
8. Entries are oldest-first and the label is in the caller's locale, asserted in both catalogues, because a tracker read newest-first tells the story backwards.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.135 — A person's own notification preferences `effort:M` · deps: T30.6

**Goal / why:** What a recipient has decided reaches them, per notification group and per channel kind (M51 T51.2b, #341). The scenario class is A CLOSED VOCABULARY OVER SOMEBODY'S OWN ROWS: the group keys and channel kinds come from code registries, not from the request, and the surface must refuse an unknown one rather than storing it. The security edge is narrow and sharp — a preference that suppresses a security alert is the failure this whole surface is shaped to prevent, so the refusal of a mandatory group is the load-bearing test and it must refuse rather than accept-and-ignore.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L2 storefront-commerce · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/notification-preferences.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/notification-preferences`
- [ ] `PATCH /me/notification-preferences`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. There is NO route parameter naming a person on either endpoint, asserted by the absence: every read and write is scoped by the authenticated session, so there is no ownership check to forget.
2. Switching off a MANDATORY group is refused with the offending group and channel named, never accepted and silently ignored — a person who believes they switched off a security alert is worse off than one who was told they could not.
3. A group classified as marketing reads as OFF for somebody who has never answered, and a PATCH that does not name it does not switch it on — asserted over the stored rows, not only the response.
4. A person with no stored rows gets every group at its declared default and no row is created by READING, so the absence of a preference is never mistaken for the absence of a notification.
5. An unknown group key, an unknown channel kind and an unknown cadence are each refused NAMING the offending entry by its index, because a 422 saying “invalid” leaves a client guessing which of eighteen switches it got wrong.
6. A channel a group's events never route to is absent from that group rather than present-and-inert, and writing to it is refused — a switch that stores a value nothing reads is the settings-table failure one level down.
7. A cadence other than realtime is refused for a group that is never digested, rather than stored and ignored.
8. The operator-audience groups do not appear on this surface at all: an ops notice goes to a recipient list an organisation names (#153), not to a person who may leave it.
9. Labels and descriptions come back resolved in the caller's negotiated locale, and a group's `mandatoryReason` is present exactly when `mandatory` is true.
10. A guest is 401 on both endpoints.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.136 — Open and click tracking — two public endpoints that must never answer a question `effort:S` · deps: T30.6

**Goal / why:** The pixel and the click redirector (M51 T51.4c, #342, D51.3). The scenario class is AN ORACLE THAT MUST NOT EXIST: both endpoints are public, unauthenticated and fetched by software nobody controls, and the only thing an attacker wants from either is confirmation that a particular message reached a particular person. Every interesting case is therefore about SAMENESS — a forged token must produce the same bytes as a real one — rather than about correctness of the happy path. The second class is OPEN REDIRECT: a redirector is a redirector, and the defence here is that there is nowhere to put a target.

**Personas:** 🧪 QA · 🌐 API · 💰 Finance

**Current state:** Phase 3 · lane L2 storefront-commerce · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/notifications/tracking.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /notifications/track/click/{token}`
- [ ] `GET /notifications/track/open/{token}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A forged, malformed or unknown token returns the SAME response as a valid one — status, headers and body — asserted as a comparison between two responses rather than as two expectations that happen to agree, so a later change adding a reason to one of them fails here.
2. The click redirector resolves ONLY to a destination stored on the delivery when the message was sent: a target supplied as a query parameter, a fragment or an extra path segment reaches nothing, asserted per shape.
3. A token names a delivery and a link INDEX and never a URL or a person, and the index is parsed as decimal digits only — “1e3”, “ 1” and “0x1” index nothing.
4. An open is recorded ONCE per delivery however many times the pixel is fetched, enforced by a unique constraint rather than a prior read, because a pixel is fetched concurrently by every proxy in the chain.
5. A recipient excluded from tracking receives a body with NO pixel and UNREWRITTEN links, asserted over the rendered bytes rather than over a flag.
6. A tracking event is personal data: it appears in that person's own export and is deleted on erasure, with a retention window shorter than the message it describes.
7. Both endpoints carry the public-unauthenticated rate-limit tier, and neither returns JSON — one is an image and one is a 302, so the response envelope and the pagination contract do not apply to either.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.155 — Saved export column sets: a private record that confers nothing `effort:S` · deps: T30.6

**Goal / why:** Five CRUD routes over a preset an operator saves for one exporter (M57 T57.7, #376). The scenario class is A PRIVATE RECORD THAT MUST CONFER NOTHING, and it has two halves that fail in opposite directions. The first is ORDINARY OWNERSHIP: no route names an owner, so the interesting cases are about somebody else's id — and the answer must be a 404 that cannot be told apart from an id which never existed, because the content being protected is a list of which columns another operator finds interesting. The second is the one worth the bundle: a preset is a SHORTHAND, never a permission (D57.7), so the test that matters is not on this surface at all — it is that citing a preset naming a personal column is refused for an operator without the capability, exactly as naming that column by hand would be.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/export-presets.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/export-presets/`
- [ ] `POST /admin/export-presets/`
- [ ] `GET /admin/export-presets/{id}`
- [ ] `PATCH /admin/export-presets/{id}`
- [ ] `DELETE /admin/export-presets/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Citing a preset that names a personal column is REFUSED for an operator who lacks the personal-column capability — asserted as producing the identical status and error code as naming that column by hand, so a preset can never become a stored bypass created once by somebody who held the capability.
2. An operator who DOES hold the capability and cites the same preset with no `reason` is still refused: a preset is not a way to skip the reason a disclosure requires.
3. A preset owned by another operator is 404 on read, on edit, on delete and on citation — asserted as a COMPARISON against an id that never existed, so a later change adding a reason to one of them fails here.
4. A preset naming a column the exporter has since dropped is refused AT CITATION naming the stale column, rather than silently narrowed to the columns that still exist — an operator handed a file missing what they asked for will act on it.
5. `presetId` and `columns` in one request is refused rather than merged or silently resolved to one of them.
6. A preset belonging to exporter A cited on an export of exporter B is refused, and the refusal names the exporter it actually belongs to.
7. The file carries the columns in the EXPORTER's order, not the preset's — one file order whatever the caller supplied, asserted by saving a preset whose keys are in a deliberately different order from the definition's.
8. The recorded job holds the RESOLVED column list and never the preset id, so deleting the preset afterwards leaves the job explainable — asserted by deleting it and re-reading the job.
9. An empty column list is refused at CREATION rather than at citation: a preset that can only ever be refused is one an operator has to discover by trying to use it.
10. Two presets with the same name for one exporter are refused by the unique index rather than by a prior read, and the same name under a DIFFERENT exporter, or by a different owner, is accepted.
11. A preset for an exporter this operator may not run is the same 404 as an exporter key that does not exist — the catalogue answers by omission and this surface must not confirm what it withheld.
12. The preset is that operator's own personal data: it appears in their export bundle beside their saved views, and it goes when their account does.
13. A guest is 401 on all five, and no endpoint is metered — it reads and writes one small private row.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.156 — Export delivery destinations: a credential that goes in and never comes out `effort:M` · deps: T30.6

**Goal / why:** Five CRUD routes over somewhere files may be sent, outside this system (M57 T57.10, #370). The scenario class is A WRITE-ONLY SECRET ON AN SSRF SURFACE, and the two halves fail in different directions. The first is DISCLOSURE: the credential arrives, is sealed, and no endpoint returns it in any shape — so the cases worth writing are the ones that would catch a widened `select` or a spread DTO, asserted over the RESPONSE BYTES rather than over a field name. The second is EGRESS: a scheduled export runs unattended with a file of real data, so an endpoint that is plaintext, or that resolves inside the private network, is refused at write time and the refusal cannot be waived by any flag. What makes the audit cases worth the bundle is that changing a bucket silently redirects a standing disclosure and looks identical from every screen.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/export-destinations.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/export-destinations/`
- [ ] `POST /admin/export-destinations/`
- [ ] `GET /admin/export-destinations/{id}`
- [ ] `PATCH /admin/export-destinations/{id}`
- [ ] `DELETE /admin/export-destinations/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. No response from any of the five contains the secret access key or the sealed blob — asserted by searching the SERIALISED body for the secret the test supplied, so a widened repository select or a spread DTO fails here rather than shipping.
2. The fingerprint is derived from the ACCESS KEY ID and not from the secret: two destinations sharing an id share a fingerprint, and changing only the secret leaves it unchanged.
3. An `http://` endpoint is refused, and there is no request shape, flag or header that accepts one — asserted as an absence, not as a default.
4. An endpoint whose host is a literal private, loopback or link-local address is refused, including the IPv4-mapped IPv6 form and the cloud metadata address.
5. An endpoint whose NAME resolves to a private address is refused, with the resolver injected so no case reaches the network; a name that does not resolve at all is refused too, because it cannot be delivered to either.
6. Changing the endpoint, bucket or path prefix writes an audit entry naming BOTH the old and the new value; a credential change appears in it only as a pair of fingerprints.
7. An operator without `export_destinations.edit` cannot create, edit or delete one, and an operator holding the permission in another organisation gets a 404 rather than a 403.
8. Deleting a destination a schedule still points at is refused with the number of schedules named, rather than surfacing the foreign-key violation the database would raise.
9. Both halves of a credential move together or the update is refused — a new key id with a stale secret fails at the first unattended delivery, hours later, with an authentication error nobody can attribute.
10. Two destinations with the same label in one organisation are refused by the unique index; the same label in another organisation is accepted.
11. A guest is 401 on all five, and no endpoint is metered — they read and write one small configuration row.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.157 — Recurring exports: a standing instruction that discloses unattended `effort:M` · deps: T30.6

**Goal / why:** Six routes over a cron with a file of real data behind it (M57 T57.10, #370). The scenario class is AUTHORITY THAT OUTLIVES ITS HOLDER: everything the schedule delivers was resolved once, under one operator's grants, and it keeps delivering after those grants change, after that operator leaves, and after the exporter's own column set moves. So the cases worth writing are the ones about the SECOND firing rather than the first — a creator who has lost the exporter's permission, a creator who has lost the personal-column right, a preset edited after the schedule cited it. The refusal that matters is the one that is LOUD: a schedule which quietly narrows what it sends, or quietly stops, is worse than one that fails, because the operator downstream keeps acting on a file they believe is complete.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` and 4 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/export-schedules.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/export-schedules/`
- [ ] `POST /admin/export-schedules/`
- [ ] `GET /admin/export-schedules/{id}`
- [ ] `PATCH /admin/export-schedules/{id}`
- [ ] `DELETE /admin/export-schedules/{id}`
- [ ] `GET /admin/export-schedules/{id}/runs`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A schedule stores RESOLVED column keys and no preset reference: editing or deleting the preset it was created from changes nothing about what it delivers, asserted on a later firing rather than on the stored row alone.
2. When the creator loses the exporter's base permission, the next firing does not run: the schedule is disabled, `disabledReason` says why, and an admin notification goes out — the schedule does not merely go quiet.
3. When the creator loses the personal-column right while the schedule includes personal columns, the same: it is DISABLED, never silently narrowed to the impersonal subset — asserted on the absence of those columns from a delivered file, not on a flag.
4. A schedule whose resolved columns identify people cannot be created without a stated reason, and that reason reaches both the audit entry and every `TransferJob` the schedule produces.
5. Two schedules delivering the same file to the same destination are refused naming the first, and the same signature in another organisation is accepted.
6. A firing is claimed by INSERTING against `(scheduleId, dueAt)`: a sweep that runs twice delivers once, proven with the second insert racing a held transaction rather than with a prior read.
7. A destination that cannot be reached leaves the run `FAILED` with a readable reason and the schedule STILL ENABLED, retried on the next firing; several consecutive failures raise a notification.
8. With the kill switch off nothing fires and the sweep says so — a switch whose effect is indistinguishable from `nothing was due` is one nobody can tell is on.
9. Firing times are minutes past midnight in the REPORTING timezone, so a schedule set for two in the morning does not drift by an hour when the clocks change.
10. A schedule naming a destination in another organisation is a 404 at creation, and a schedule for an exporter the caller may not run is a 404 on every read — the surface does not confirm what the catalogue withheld.
11. A guest is 401 on all six, and no endpoint is metered: there is no `run now`, so nothing here triggers a file on demand.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.140 — Coupon rulebooks — draft, preview, publish `effort:M` · deps: T30.6

**Goal / why:** The promotion behind the codes (M55 T55.4c, #555, #687). The scenario class is A DRAFT THAT REDEEMS NOTHING AND A PUBLISH THAT CHANGES EVERYTHING AT ONCE: editing is free and invisible to every customer, and one act then moves what every code backed by the rulebook is worth, including codes already in customers' hands. Every interesting case is therefore about the BOUNDARY between the two — that a draft edit reaches no redemption, that a publish is atomic, and that the two are different permissions. The second class is CONCURRENCY WITH A LOSER: two publishes must not both succeed, because the second would be publishing a draft its operator never read.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 7 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/coupon-rulebooks.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/coupon-rulebooks/`
- [ ] `POST /admin/coupon-rulebooks/`
- [ ] `GET /admin/coupon-rulebooks/{id}`
- [ ] `PATCH /admin/coupon-rulebooks/{id}`
- [ ] `POST /admin/coupon-rulebooks/{id}/coupons`
- [ ] `POST /admin/coupon-rulebooks/{id}/preview`
- [ ] `POST /admin/coupon-rulebooks/{id}/publish`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Editing a draft leaves the money on an existing cart's coupon unchanged, asserted by evaluating the same cart before and after the edit and comparing the figures — not by asserting that the draft column changed.
2. A publish writes the version row and moves the pointer in ONE transaction: a forced failure of either leaves NEITHER, asserted over the specific rows rather than over a count.
3. Two concurrent publishes of one rulebook produce exactly ONE version and the loser is refused NAMING the version that won, staged with an open transaction holding the number rather than with two requests that would serialise and prove nothing.
4. A draft naming an unknown rule type SAVES and REFUSES TO PUBLISH, with the refusal naming the offending index and type — a draft is allowed to be half-written, a published version is not.
5. The preview evaluates the DRAFT against a caller-supplied cart and writes nothing at all, asserted with a row-and-version snapshot over the coupon tables taken either side of the call.
6. An operator holding `coupons.edit` but not `coupons.publish.create` edits the draft and is 403 on publish; the publish permission is proved HOLDABLE by building an operator who holds it and passing the gate.
7. A rulebook in another organisation is 404 on every one of the six endpoints — the same answer a made-up id gives, so no caller learns that an id exists elsewhere.
8. A publish appears in the audit log with the rulebook, the version NUMBER and the actor; a preview appears nowhere, because it is a read.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.150 — The refund-attempt desk — settling money that left with no answer `effort:M` · deps: T30.6

**Goal / why:** M68 T68.2 (#678). The scenario class is A DECISION THE SYSTEM COULD NOT TAKE: an `ERROR` attempt means the gateway never answered, so the claim is deliberately NOT released (D50.15) and the amount sits outside the refundable total until a person reconciles against the provider's statement. Every interesting case is therefore about the DIFFERENCE between what a gateway said and what a person established — `answeredAt` against `resolvedAt` — rather than about the happy path, which is two column writes. The second class is SEPARATION OF DUTIES: issuing a refund and settling what became of it are different grants, and the endpoint is where that is enforced.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L2 storefront-commerce · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/refund-attempts.routes.ts` · `src/services/order/refund-resolution.service.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/refund-attempts/`
- [ ] `POST /admin/refund-attempts/{id}/resolve`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An `ERROR` attempt resolved as FAILED releases the claim and `Order.refundedCents` falls by exactly the attempt's amount; resolved as SUCCEEDED it does not move at all — asserted as two cases, because “the operator confirmed it” reads like something that ought to change a number.
2. A resolved row carries the actor, the timestamp and the evidence note, and `answeredAt` stays NULL — asserted together, since a human decision that reads as the gateway's own answer is the defect and not merely an omission.
3. Resolving an attempt already SUCCEEDED or FAILED is refused by MESSAGE KEY, not merely by status: `refund_resolution.already_terminal` is what a second operator sees, and a 409 alone cannot be told from “no such attempt”.
4. Two operators resolving the same attempt concurrently release the claim ONCE, raced at the service rather than through two injections — two requests serialise on the pool and pass against any implementation.
5. The queue returns every `ERROR` and a `PENDING` only when older than `stalePendingMinutes`; with the parameter absent PENDING is EXCLUDED, asserted with a freshly claimed attempt that must not appear.
6. 🔒 An operator holding `orders:manage` — which issues refunds — is refused the resolution, and one holding `order_refund_resolve:manage` is allowed: the separation is asserted by BUILDING both operators, never by reading a catalogue.
7. 🔒 An attempt belonging to another organisation is absent from the queue and 404 on resolution, with the test asserting its own corpus first — that two organisations and two attempts really exist — because a leak test whose fixture built one organisation returns the same green forever. `OrderRefundAttempt` is scoped through its parent, so neither organisation registry examines it (#688) and this case is the only thing that does.
8. The gateway reference an operator enters by hand is recorded as `OPERATOR`, never as `GATEWAY` (#677 AC6), and the payment's own `providerRef` and idempotency key are absent from both responses.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.165 — The translation memory — reading what was learned and what it saved `effort:S` · deps: T30.6

**Goal / why:** M61 T61.1 (#451). Two reads over an asset that is written only by APPROVALS — a person correcting a machine field — so the interesting cases are about what the surface must NOT do: no write endpoint exists at all, the list is the operator's own organisation with no parameter that widens it, and the savings figure comes from the ledger's frozen MEMORY_HIT rows rather than being recomputed at today's price. The second class is HONESTY OF THE ECONOMICS: a serve that never reached a written sister must not appear as a saving.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/translation-memory.routes.ts` · `src/services/content/translation-memory.service.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/i18n/translation-memory/`
- [ ] `GET /admin/i18n/translation-memory/savings`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The unit list is the caller's organisation only, asserted with units in TWO organisations and an operator in each — same source string, different approved target — because a leak here serves one tenant the other's phrasing.
2. The savings response's `avoidedCostMinor` equals the SUM of the window's MEMORY_HIT ledger rows, asserted after changing the provider's price between two serves — the figure must reflect each serve's own day, not today's list.
3. A `days` outside 1–365 and an unknown query key are 400 by schema, not clamped or ignored (#530).
4. Neither endpoint is metered and neither can cause a provider call — the savings read works with every provider disabled and every breaker open.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.166 — The glossary — terms that survive translation, and what changing one costs `effort:S` · deps: T30.6

**Goal / why:** M61 T61.2 (#452). Five endpoints over a tenant's brand vocabulary. The scenario classes are two: TENANCY (a glossary is one organisation's, the same term coexists in two with different fixed targets, and neither reads the other's — AC 6), and THE COST OF A CHANGE (every write, delete and import advances the glossary revision, which is what makes T61.1's memory stop serving units approved under the old vocabulary — AC 5, the interaction the breakdown flags as the one nobody plans for). The protection mechanics themselves — longest match, boundaries, placeholder round-trips, verification of the returned text — are service-level and tested where they live.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/glossary.routes.ts` · `src/services/content/glossary.service.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/i18n/glossary/`
- [ ] `POST /admin/i18n/glossary/`
- [ ] `PATCH /admin/i18n/glossary/{id}`
- [ ] `DELETE /admin/i18n/glossary/{id}`
- [ ] `POST /admin/i18n/glossary/import`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Every write path advances the revision exactly once — including a 500-row import, which is ONE change somebody made, not five hundred.
2. A delete advances the revision too, asserted separately: max(updatedAt) could never see it, which is why the counter exists.
3. Reads are `content.*.view` and writes `content.*.edit`, asserted by building both operators — the glossary is editorial power, not platform power.
4. A term of another organisation is 404 on PATCH and DELETE — the same answer a made-up id gives.
5. An import above 500 rows and an unknown body key are 400 by schema (#530); a duplicate term within one import resolves last-row-wins rather than by chance.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.167 — Bulk translation — the estimate before the spend `effort:S` · deps: T30.6

**Goal / why:** M61 T61.6 (#454). Three endpoints in a deliberate order: estimate, start, read. The scenario class is SPEND VISIBILITY — this is the first single act in the product that can spend real money in one click, in a system with a deliberate absence of a hard spend ceiling. The estimate calls no provider and is unmetered; the START is metered and freezes the figures the operator confirmed on the run row; progress derives from the per-entry child jobs so one entry's failure never rolls back another.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/bulk-translate.routes.ts` · `src/services/content/bulk-translate.service.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/i18n/bulk-translate/`
- [ ] `GET /admin/i18n/bulk-translate/{id}`
- [ ] `POST /admin/i18n/bulk-translate/estimate`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The start recomputes the estimate server-side and freezes it — the stored figures are what the operator was told, not what the price later became.
2. With every provider's breaker open the start is ONE 400, and no run row, no child job and no queue entry exists afterwards.
3. A repeated identical request creates no second spend: fully-translated entries are skipped with the reason on the run, and an all-skipped selection refuses to start.
4. The selection ceiling comes from the `bulk_translate_max_entries` setting at request time, not from the schema bound.
5. A run of another organisation is 404 on read — the estimate a tenant confirmed is its own spend record.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.168 — Translation review — the queue, the sheet, and the two verbs `effort:S` · deps: T30.6

**Goal / why:** M61 T61.7 (#453). Four endpoints over a DERIVED state: a DRAFT carrying machine-origin rows IS the review queue (AC 1) — no status field exists to drift. The scenario classes are AUTHORITY (the two verbs carry `translation_review.process`, a grant no `content.*` wildcard reaches — the person who spends is not the person who approves, AC 6) and CONSEQUENCE (approve derives the T61.4 verdict, teaches the memory `review`-approved units, and releases the publish gate; reject records discarded and releases nothing).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 4 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/translation-review.routes.ts` · `src/services/content/translation-review.service.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/i18n/review/`
- [ ] `GET /admin/i18n/review/{id}`
- [ ] `POST /admin/i18n/review/{id}/approve`
- [ ] `POST /admin/i18n/review/{id}/reject`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An operator holding content:manage can request a translation and is 403 on approve — the distinct-grant assertion, both directions.
2. Approve on an entry with no machine fields is 400, not a silent no-op — re-approving nothing is a claim.
3. The queue and sheet never store anything; the reviewer's edit goes through the ordinary validated entry update.
4. With `translation_review_required` off, publish needs only D45.1's named human — the setting only ever tightens.
5. Another organisation's draft is 404 on every path — the same answer a made-up id gives.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.175 — Direct-to-storage uploads — the grant and the confirm `effort:M` · deps: T30.6

**Goal / why:** M60 T60.3/T60.4 (#202, #203). Its own bundle rather than more criteria on T30.37, because it is a different kind of surface: the library's endpoints carry bytes through this server and return a resource, and these mint and redeem a short-lived CAPABILITY whose file never touches the server. The scenario classes are AUTHORITY (who may mint, for which policy, and whose grant they may redeem) and CONSEQUENCE (a confirmed grant produces the same `Asset` row the in-process path would have written, and an unconfirmed one leaves nothing behind).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/media-uploads.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/media/uploads`
- [ ] `POST /admin/media/uploads/{id}/confirm`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The conditions are enforced by STORAGE and not by us: an over-sized, under-sized, wrong-typed or key-rewritten post is refused by the provider, and a compliant one is accepted — the acceptance asserted beside the refusals, because a broken signing URL refuses everything and would pass a suite of refusals alone.
2. The client never chooses the key: a post with a modified `key` field writes nothing at either address, asserted against the bucket rather than against the response.
3. A caller without `media.create` is refused without learning whether the named policy exists — the same answer a made-up policy key gives.
4. The issuance quota refuses with its own error code rather than the limiter's, and the refusal reaches the log with the actor and the organisation on it.
5. A declared size above the policy's per-kind cap is refused BEFORE a grant is minted, with the same message key the real upload would have given.
6. Confirm is idempotent under a concurrent double-call: one asset row, and the loser reads the winner's answer rather than writing a second.
7. Confirming another organisation's grant is refused, and the object is untouched.
8. The response carries no storage key and no long-lived credential; the signing key id in the presigned fields is SigV4 working and is asserted present, so nobody tightens the check into one that fails on a correct grant.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.176 — The in-process upload endpoint — this instance standing in for a bucket `effort:S` · deps: T30.6

**Goal / why:** M60 T60.7 (#50). Its own bundle rather than criteria on T30.175, because the AUTHORITY question is the opposite one: T30.175 asks who may mint a capability, and this asks what a holder of one may do with it. There is no session here by design — the signed policy is the credential, exactly as it is on S3 — so every scenario is about the document rather than about the caller. The second class is EXISTENCE: on an instance running direct-to-storage this path is not an endpoint that refuses, it is one that does not exist, and it must answer as such.

**Personas:** 🧪 QA · 🌐 API · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 1 endpoints. Every one already has a scenario document. No test file in the suite reaches any of them — this bundle writes the first.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/media/uploads.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /media/uploads/local`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. On an instance running direct-to-storage the path answers 404 — not 400 and not 503, because either would tell an unauthenticated caller which shape this deployment runs.
2. A post satisfying every condition is accepted and the bytes are asserted ON DISK, not from the response: a 204 says the handler returned, and only the file says the upload happened.
3. A tampered `key` field writes nothing at either address, and a policy document edited to widen its own byte range is refused on the signature it was minted with.
4. The refusal names the CONDITION and nothing about the bytes — the conditions came from this server and were handed to this caller, and describing the file would make an upload endpoint a file-inspection oracle for anybody holding one spent grant.
5. The route re-implements no condition: it calls the driver's own accept function, so a rule changed in one shape cannot pass in the other.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.170 — The first-run tour, and the progress that must survive re-authoring `effort:S` · deps: T30.6

**Goal / why:** M62b T62.7 (#8). Two endpoints over a tour that is CONTENT: its steps are entries of the `tour` content type, authored and translated in the panel. The scenario class is A CONTRACT ACROSS TIME — the tour is edited after people have walked it, and progress is recorded against the authored step KEY rather than an entry id precisely so that re-authoring, re-creating or translating a step does not silently reset everybody. The second class is INSTANCE SHAPE: a step naming a feature this instance has switched off is omitted, which is what makes the tour white-label rather than merely translated.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L4 member-services · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/content/me-onboarding.routes.ts` · `src/services/content/onboarding/onboarding.service.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/onboarding`
- [ ] `POST /me/onboarding/complete`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An instance with no tour authored answers 200 with an empty tour on both endpoints — never a 404, and never an error a first-run panel has to special-case.
2. Completing an already-complete step succeeds and keeps the ORIGINAL completion time; the timestamp is a fact about the person, not about their last click.
3. A step re-created under the same key keeps its progress, and a step added after somebody finished the tour is incomplete for them — asserted over the stored rows, not only the response.
4. A step whose feature flag is off is absent from the tour AND excluded from `totalCount`, so a tour can always reach completion; a step naming an unknown feature is absent too.
5. There is NO field naming a user on either endpoint, asserted by the absence: progress is read and written from the session, so there is no ownership check to forget.
6. A step key no authored step carries is a 404 on complete, rather than a row nothing can ever read.
7. A step with no translation falls back to the default locale and REPORTS that locale, so a fallback is visible rather than looking translated.
8. A guest is 401 on both endpoints.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L4 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.171 — The buyer's library — a list in front of a capability mint `effort:M` · deps: T30.6

**Goal / why:** M62b T62.8 (#1). Two endpoints of very different risk behind one prefix. The list is an ordinary authenticated read; the link is a CAPABILITY MINT — it returns an unforgeable token that opens a purchased file and outlives the request, which is why it is `metered` and the list is not. The scenario classes are OWNERSHIP WITHOUT DISCLOSURE (another buyer's entitlement id and an invented one must be the same 404) and AN ALLOWANCE THAT SURVIVES RE-ISSUE (a new link must never reset the purchase's download limit, or the limit is unenforceable by anyone willing to click twice).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L4 member-services · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/me-downloads.routes.ts` · `src/services/order/download-library.service.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/downloads`
- [ ] `POST /me/downloads/{id}/link`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Another buyer's entitlement id and a made-up one produce the identical 404 body — asserted against each other, not merely against 404.
2. Minting a link kills the previous one at that instant: the old token is refused afterwards, and there is never a second live token for one purchase.
3. The purchase's download allowance is NOT reset by a re-issue — asserted over the stored row — and a spent allowance answers 409 rather than another link.
4. An EXPIRED link is re-mintable from the library: expiry is not a dead end, and the row stays listed with `expired: true` rather than disappearing.
5. A refunded or cancelled order's entitlements vanish from the list and refuse a mint; a PARTIALLY refunded order's do not, and the rule is written down rather than emergent.
6. The same file bought on two orders appears TWICE, each naming its own order and carrying its own allowance.
7. A guest's order (no `userId`) is unreachable from any library — the entitlement is scoped to the ACCOUNT, never to the email snapshot.
8. The mint is declared `metered` and keyed by actor, and the list beside it is not — asserted from the generated spec.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L4 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.180 — Curated collections — administering a rail, its members and their order `effort:M` · deps: T30.6

**Goal / why:** M52 T52.3-T52.5 (#714, #715, #716). The whole admin surface over an editorial object whose guarantees are DATABASE constraints rather than service rules. Three scenario classes. AUTHORITY: `collections` is its own resource reached by `content:manage`, and the positive half of every verb is asserted by BUILDING a holder — a resource declared and expanded to by nothing answers 403 to everybody including a super-admin, and every negative test passes (#691). TENANCY: another organisation's collection is NOT FOUND rather than forbidden, and a member from another organisation is refused without disclosing whether it exists — two different rules, checked on the collection and on the member separately. ATOMICITY: a reorder is one request carrying the whole arrangement, applied under an optimistic version claim, and a partial arrangement is refused rather than silently dropping what it omitted.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 9 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` and 5 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/collections.routes.ts` · `src/services/content/collection-admin.service.ts` · `src/repositories/content/collection.repository.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/collections/`
- [ ] `POST /admin/collections/`
- [ ] `GET /admin/collections/{id}`
- [ ] `PATCH /admin/collections/{id}`
- [ ] `DELETE /admin/collections/{id}`
- [ ] `GET /admin/collections/{id}/items`
- [ ] `POST /admin/collections/{id}/items`
- [ ] `DELETE /admin/collections/{id}/items/{itemId}`
- [ ] `PATCH /admin/collections/{id}/order`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A reorder of twenty items is achieved by ONE request and a test asserts the request count, not merely the resulting order — the failing design (N position updates) produces the right order too.
2. Two editors reordering concurrently with the same read version: one succeeds, the other gets a conflict, and the stored order is one of the two submitted and never a blend. Genuinely concurrent — two overlapping transactions, not two sequential calls.
3. An arrangement that omits a member, names one twice, or names a member of another collection is refused; the positions afterwards are read back and are contiguous from zero.
4. Adding the same member twice is refused with a specific message key — never silently deduplicated and never accepted as a second row — asserted once per member type, because the constraint is three separate indexes.
5. 🔒 A member belonging to another organisation is refused and the refusal is INDISTINGUISHABLE from the one a made-up id gets: same status, same message. Asserted with a two-organisation fixture, which is the only way to tell the two answers apart.
6. Removing from the middle re-contiguates the remaining positions, asserted by reading the positions back rather than by counting rows — a gap is not untidiness, it tells a public reader something was removed (T52.6).
7. A duplicate `key` within one organisation is a 409 naming the key, and the SAME key in two organisations is accepted — both asserted, because the per-organisation uniqueness is the half a global index would break silently.
8. `key` is not editable: a PATCH carrying one is refused by schema rather than ignored, because a surface addresses the collection by it and changing it breaks the render with nothing on the server knowing which surfaces those were.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.181 — Curated collections — the public read that must not describe what it hid `effort:M` · deps: T30.6

**Goal / why:** M52 T52.6 (#717). One endpoint, and every scenario is a way of asking the same forbidden question: how many things are in this rail that you cannot see. The visibility filter is COMPOSED from the rules that already exist — the entry read's published/not-deleted/`sqlFor` triple, `entitlementSql`, the term/taxonomy active pair, and the profile's `isPublic AND APPROVED` — rather than restated, and it runs INSIDE the query ahead of `LIMIT`/`OFFSET`. The scenario classes are DISCLOSURE (the total, the rendered order and the empty cases each answer the question in a different currency) and PAGINATION (a filter after the page cut repeats and skips rows at every boundary).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L1 public-read · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/public/collections.routes.ts` · `src/services/content/collection-read.service.ts` · `src/repositories/content/collection-read.repository.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /collections/{key}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. 🔒 A collection holding a published entry, an unpublished one and a published one returns exactly two, in that relative order, and reports a total of 2 rather than 3.
2. 🔒 The rendered order carries no gap where a hidden member was: the ordinal is 1-based, contiguous, and continues across pages rather than restarting — the stored `position` is never exposed.
3. 🔒 A collection whose members are ALL invisible reads as an empty collection, indistinguishable from a genuinely empty one: 200, no items, total 0 — never a 403, and never an empty page with a non-zero total.
4. An empty collection is an empty ordered set rather than a 404; only an unknown key is a 404.
5. 🔒 With a thousand members and half hidden, INTERLEAVED rather than trailing, page 2 neither repeats nor skips a visible member. A hidden tail passes a filter-after-pagination implementation, which is why the fixture interleaves.
6. 🔒 A user member is present only when their profile is both public and approved, and is projected through the shared public actor shape — never a wider field list, and never an anonymous placeholder standing in for somebody whose `isPublic` is false.
7. A member entry belonging to another organisation is absent from the public read even if a row for it exists, because the query restates the organisation narrowing rather than trusting the write path.
8. The admin read of the same collection returns the hidden members and marks them, and the mark is computed with the same predicate the public read pages by — asserted against the same fixture, so the badge and the storefront cannot disagree.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L1 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.185 — Contact numbers — as many as a person has, and the identity column left alone `effort:S` · deps: T30.6

**Goal / why:** M54 T54.1 (#557). The scenario class is IDENTITY vs CONTACT: `User.phone` is the instance-unique OTP login identifier and `UserPhone.number` is contact data that MAY repeat across accounts, and the whole risk of the task is the two being merged. Two people sharing a household landline is the motivating case and the first test. The second class is OWNERSHIP — every verb is scoped by `userId`, and an address may name one of the caller's own numbers and nobody else's.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L3 identity · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/user-phone.routes.ts` · `src/services/account/user-phone.service.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/phones/`
- [ ] `POST /me/phones/`
- [ ] `PATCH /me/phones/{id}`
- [ ] `DELETE /me/phones/{id}`
- [ ] `POST /me/phones/{id}/primary`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Two different users store the SAME number and both rows exist — the uniqueness is `(userId, number)` and never global.
2. Adding a contact number leaves `users.phone` and `users.phone_verified_at` byte-identical, and the instance-wide uniqueness of the login identifier still holds.
3. A number is stored E.164-normalised whichever punctuation was typed, and one with no country code is refused with a message naming the format rather than "invalid".
4. The primary swap leaves exactly one row primary for THIS user and touches no other user's rows; deleting the primary promotes another rather than leaving a list with none.
5. Deleting a contact number an address references leaves the address standing with a null reference — never a cascading delete.
6. A person with no numbers reads an empty list, not a 404; and user A gets 404, never 403, on user B's number id.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.186 — The place tree — the only way a gazetteer ever gains a city `effort:M` · deps: T30.6

**Goal / why:** M54 T54.4 (#721). The scenario class is DERIVED STATE: `path` and `depth` are computed from the parent and appear in no request body, so the first question is what happens when a caller sends one — and the second is whether a move rewrites the WHOLE subtree or only the node somebody looked at. The seed stops at PROVINCE, so this surface is the only mechanism by which the tree grows: a test that never creates a city below a seeded province has not exercised the reason the task exists. The third class is OVERLAPPING REFUSALS — cycle, level and depth answer one request shape with one status code, so every assertion reads the message rather than the 400.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 9 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/`, 1 reached only from elsewhere in the suite and 3 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/divisions.routes.ts` · `src/services/geo/division-admin.service.ts` · `src/services/geo/division-validation.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/divisions/`
- [ ] `POST /admin/divisions/`
- [ ] `GET /admin/divisions/{id}`
- [ ] `PATCH /admin/divisions/{id}`
- [ ] `DELETE /admin/divisions/{id}`
- [ ] `PATCH /admin/divisions/{id}/move`
- [ ] `PUT /admin/divisions/{id}/translations/{locale}`
- [ ] `PATCH /admin/divisions/reorder`
- [ ] `GET /admin/divisions/search`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A body carrying `path` or `depth` is refused, and a created node's path names exactly its ancestors in order.
2. A city is created under a province, a neighbourhood under a city, and a city DIRECTLY under a country — the three shapes the seed cannot produce.
3. Moving a node with children rewrites every descendant's path and depth in one transaction; a partial move leaves no rows behind.
4. The three refusals a move can hit are told apart by their messages, not by the status code they share.
5. An operator without `settings:manage` is refused on every write AND a super-admin reaches every one — both directions, because the first half passes on its own when a resource is unreachable (#691).
6. Search matches a per-locale name and returns each hit with its ancestor path; two same-named places under different parents come back distinguishable.
7. Deleting a place that still contains others is refused by name, and the sibling reorder touches only that set.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.190 — Report drill-through & period annotations `effort:M` · deps: T30.6

**Goal / why:** M59 T59.2 (#399) and T59.4 (#402). The scenario class is TRUST: a drill-through must never contradict the number it was opened from, so it binds to the cached answer the caller names and REFUSES — 200, `reconstructed: false`, with a reason — rather than answering as at now. The record permission is separate from the report permission because a report right is granted widely precisely for being an aggregate. Annotations hang off a report period rather than a row, and are read alongside the figures without entering the cached result.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 4 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` and 1 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/reports.routes.ts` · `src/services/reports/drill-through.ts` · `src/services/reports/annotations.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/reports/{key}/annotations`
- [ ] `GET /admin/reports/{key}/drill-through`
- [ ] `PATCH /admin/reports/annotations/{id}`
- [ ] `DELETE /admin/reports/annotations/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An operator who may run the report but not read its records is 403 on the drill-through — asserted by the MESSAGE, with an actor who fails only that check.
2. A stale or absent `at` is a refusal with `reconstructed: false` and no records, never a fresh answer under an old number.
3. A report declaring no drill-through is 404 on the path, not 400 — absence is the default and needs no field to say so.
4. Annotating requires the report's own permission; a period key is composed in one place and a key naming another report's period is refused.
5. Editing or deleting another organisation's annotation is 404 — the same answer a made-up id gives.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.195 — A field list worth naming `effort:S` · deps: T30.6

**Goal / why:** Named field sets (M58 T58.4, #191): the same list of sub-fields — an address, a price, a contact — declared once and applied to every group field and spec key that needs it, instead of retyped per resource and drifting. The bundle is what a shared declaration owes the answers already given under it: a set is applied by COPY into each owner's item slot, so the copies must be re-applied inside one transaction or not at all, and every refusal must land BEFORE the first write rather than half-way through the owners.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/field-sets.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/field-sets/`
- [ ] `POST /admin/field-sets/`
- [ ] `GET /admin/field-sets/{id}`
- [ ] `PATCH /admin/field-sets/{id}`
- [ ] `DELETE /admin/field-sets/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Retyping a member is refused outright, with no `force` path: the stored values stay reachable and mean something else, which nothing downstream would report.
2. Removing a member anybody has answered is refused with the owning field and the count; forced, the values are RETAINED and unreachable, and the force is audited.
3. A set carrying a member the `spec` surface will not accept is refused for every spec key already using it — the surface check runs against the set's real reach, not against `content` alone.
4. Renaming a set's key re-points every content field definition and spec key in the same transaction; a failure part-way leaves no owner pointing at a key that no longer exists.
5. A set still in use cannot be deleted, and the refusal names how many owners hold it rather than reporting a foreign-key error.
6. A member may carry a condition and deliberately carries NO permission: a per-member read gate would have to walk into array items, which the field-permission bundle forbids.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.200 — Support-visit review `effort:S` · deps: T30.6

**Goal / why:** What support DID in one visit (M64 T64.2, #171). There is no new table behind this — a visit is its own audit rows, grouped by an id minted with the token — so the bundle is about the two claims the view makes and the one it must not: that a visit is the unit, that an act outside a visit never appears, and that an empty list means NO ACTION WAS RECORDED rather than that nothing happened.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/support-visits.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/support-visits/`
- [ ] `GET /admin/support-visits/{visitId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Two visits by the same operator to the same customer five minutes apart do not merge: the boundary is the minted visit id, never a time window.
2. 🔴 A visit with no actions returns `actionCount: 0` beside a `recording` object stating that reads are not recorded — the response must never let a client conclude that nothing happened.
3. An act taken by the same operator OUTSIDE any visit carries no visit id and is absent, and an act taken inside a DIFFERENT visit is absent too.
4. A visit with no stop row reports `live: true` and a null `endedAt`, rather than being omitted or reported as ended.
5. The read is bounded by the `(impersonation_visit_id, created_at)` index, and the detail's action list is paginated with real page metadata rather than truncated.
6. Both routes require the audit grant; `supervision:read` does not open them, because that would be a second and weaker door into the audit table.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.201 — The outbound link check `effort:M` · deps: T30.6

**Goal / why:** 🔒 Server-side request forgery (M65 T65.5, #503). The feature is small — check the outbound links in entry bodies, once, on request — and the surface is not: a feature that fetches a URL somebody else wrote will, on request, fetch the cloud metadata service. The bundle is about the boundary rather than the report: what the check is on, when it runs, and the two facts an operator must never see merged.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 4 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/links.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/links/checks`
- [ ] `POST /admin/links/checks`
- [ ] `GET /admin/links/checks/{id}`
- [ ] `GET /admin/links/checks/{id}/results`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. 🔴 The refusal is on the RESOLVED ADDRESS and never on the URL string, and it happens inside the connection's own DNS lookup — so there is no second resolution that could answer differently between the check and the socket.
2. 🔴 A URL whose host is already an IP literal never reaches that lookup at all, so it is judged before the request. This is not a theoretical hole: it was the first version of this code, and `http://169.254.169.254/` walked through the whole boundary untouched.
3. 🔴 A public URL that redirects into a refused range is refused ON THAT HOP. One check before the first request would follow the 302 straight into the metadata service.
4. 🔴 A link refused by policy is reported as REFUSED, never as BROKEN. They are different facts: one sends an operator to fix a link that is fine, and hides that a page here points at the internal network.
5. 🔒 The results hold a URL, an outcome and a status code — never the fetched content. The model has no column that could hold it, and a test asserts the whole serialised row against a body the target actually sent.
6. Requests are sequential with a fixed delay and the worker is `concurrency: 1`: two hundred links to one domain arriving at once is indistinguishable from an attack.
7. The report states what it covered — entry bodies only, and the instance's single storefront address — because a surface silently omitted reads as a surface with no broken links.
8. No raw `fetch` to a variable host exists anywhere in `src/`, asserted structurally against an exemptions registry that names every existing call site with the reason its host cannot be steered.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.202 — A visitor's saved searches `effort:M` · deps: T30.6

**Goal / why:** A stored query, re-authorised at execution (M66 T66.4, #433). The scenario class is TIME: a saved search outlives the state it was saved in, and the only interesting question is what it does when the world has moved. Everything worth reviewing here happens between the save and the run.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 4 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` and 1 reached only from elsewhere in the suite — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/saved-searches.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/saved-searches/`
- [ ] `POST /me/saved-searches/`
- [ ] `DELETE /me/saved-searches/{id}`
- [ ] `GET /me/saved-searches/{id}/run`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. 🔴 No permission snapshot and no cached result set. A search saved in March returns what the viewer may see in September — asserted by unpublishing an entry BETWEEN the save and the run, because a test that saves and runs in the same second has not examined the claim at all.
2. 🔴 A filter that has since been retired or made admin-only REFUSES with that filter's key. It is never dropped: dropping a clause is how a saved search silently WIDENS, and a query returning more than it did is the one failure this must not have.
3. 🔒 Another visitor gets a 404, not a 403 — the narrowing is in the WHERE rather than a check afterwards, because "this exists but is not yours" is an enumeration oracle.
4. 🔒 An account is required. There is no anonymous variant: a durable identifier for somebody not signed in is a tracking surface this product does not have, and a guest's saved list vanishes with their cookies.
5. The filters are structured data validated against the filter registry, never a raw query string — a stored query string is a stored parser.
6. A declared per-user limit, refused with the limit named. Editing an existing search at the limit still works: the ceiling is on how many are kept.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.203 — Changing a sign-in identifier, in two phases `effort:S` · deps: T30.6

**Goal / why:** The two endpoints that complete or abandon a change to an identifier the account signs in with. What is asserted is the same sentence twice: nothing moves until the secret sent to the new address or number comes back, and the answer is the same whether or not somebody else already holds it.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L3 identity · 4 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/email-change.routes.ts` · `src/routes/account/phone-change.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /me/profile/email`
- [ ] `DELETE /me/profile/email`
- [ ] `DELETE /me/profile/phone`
- [ ] `POST /me/profile/phone/confirm`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The two-phase email change (M34 T34.6b) never moves the address early: with a change pending, sign-in still works with the current one, and only following the confirmation link swaps them. A request naming an address that already has an account is answered exactly as one naming a free address.
2. The two-phase phone change (#1086) commits `User.phone` and stamps `phoneVerifiedAt` only when the code sent by SMS to the new number is submitted — and that is the ONLY write in the tree that sets that column.
3. `POST /me/profile/phone/confirm` answers 200 with an `outcome` of `changed`, `expired` or `unavailable`, and 422 for a code that names no pending change OR another account's — the two refusals being indistinguishable.
4. Both DELETEs are idempotent: cancelling when nothing is pending is a 200, never a 404, because a 404 would report whether a change was in flight.
5. Neither endpoint takes an identifier, so a two-actor scenario is the only thing that can catch a handler cancelling or confirming by pending VALUE rather than by session.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.204 — Granting a customer a membership, and taking it back `effort:S` · deps: T30.6

**Goal / why:** The operator grant and revoke (M48 T48.1d, #1279). The scenario class is SEPARATION OF POWERS: a grant moves value with no money behind it, so the plans' own permission must not reach it, and each scenario ends at what the customer can then reach rather than at the row written.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 4 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` and 1 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/customer-memberships.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/commerce/customers/{userId}/memberships`
- [ ] `POST /admin/commerce/customers/{userId}/memberships`
- [ ] `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke`
- [ ] `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An operator holding `settings:manage`, which edits the membership price list, is refused the grant with 403, and nothing is written.
2. A grant is active at once, marked GRANTED with its reason and its operator, audited, and the customer's entitlements include the plan's before the response is read.
3. A reason of only spaces is a 422 naming `reason`, for the grant and the revoke alike.
4. A revoke is CANCELLED and kept, audited, and the entitlements stop at once.
5. A membership named under another customer's path is a 404, and is not revoked.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.205 — A product's units, and the thresholds that arm the stock alerts `effort:S` · deps: T30.6

**Goal / why:** A unit's low-stock and stop-sell thresholds (M38 T38.4a, #1280). The scenario class is A NUMBER THAT ARMS SOMETHING: each write is asserted at what it arms — the low-stock alert fires, the sale is refused — because a stored number nothing reads is the state the issue was.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 10 endpoints. Every one already has a scenario document. 10 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/inventory.routes.ts` · `src/routes/admin/stocktakes.routes.ts` · `src/routes/inventory/verification.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /inventory/waitlist/unsubscribe/{token}`
- [ ] `GET /admin/inventory/items/{serial}/warranty`
- [ ] `GET /admin/inventory/products/{entryId}/option-images`
- [ ] `PUT /admin/inventory/products/{entryId}/option-images`
- [ ] `GET /admin/inventory/products/{entryId}/units`
- [ ] `POST /admin/inventory/products/{entryId}/units`
- [ ] `GET /admin/inventory/units`
- [ ] `PATCH /admin/inventory/units/{id}`
- [ ] `POST /admin/inventory/units/{id}/retire`
- [ ] `PATCH /admin/inventory/units/{id}/thresholds`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A threshold set is read by the operations alert and by the stop-sell rule: the alert counts the unit, and a hold at the stop line is refused.
2. A stop-sell threshold above the low-stock one is a 422 naming `stopSellThreshold`, measured against the value the unit will hold after the write, not the body alone.
3. `null` clears either threshold; an empty body, a negative, a fraction and an unknown field are 400.
4. The write is audited with both sides of the change.
5. The list answers the same through any translation of the product: stock belongs to the product, not to one language's row.
6. Across products (D5 of #1470), `stock=low` lists what the low-stock alert counts, and another organisation's units are never listed.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.206 — What the instance is running, and what it composed `effort:S` · deps: T30.6

**Goal / why:** The developer's answer to 'what is this instance running?' without SSH (M74 T74.5, #1149 D7). Five endpoints: two reports, and the background queues with their failed jobs (D9 of #1470). What they show: the build (version, commit, build date), the schema against it, the modules with their feature keys, and every extension point with what this app composed into it (IDEA-70.1, IDEA-72.1). The scenario class is A SURFACE THAT FINGERPRINTS: each assertion is about who may read it, and what the public surfaces must not say.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 5 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` and 2 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/system.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/system/extension-points`
- [ ] `GET /admin/system/info`
- [ ] `GET /admin/system/queues`
- [ ] `GET /admin/system/queues/{queue}/failed`
- [ ] `POST /admin/system/queues/{queue}/failed/{jobId}/retry`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Only `instance:manage` reaches any of them: a guest is 401, an ordinary admin and a super_admin are 403.
2. The version, commit and build date are the image's, read in one place (`src/version.ts`); a development checkout reports `0.0.0-development` and its own commit, and never fails.
3. `/health` names the version only when `EXPOSE_VERSION=true`, and never the commit; `/docs/json` carries neither.
4. An app with a module disabled lists every catalogue slot and none of that module's entries.
5. A failed job is described by its name, its attempts and its error's first line: its data and its stack are never served, and its retry is audited.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.207 — An account's one-click way out of marketing `effort:S` · deps: T30.6

**Goal / why:** The link in a marketing reminder sent to a previous customer who never subscribed (#1330). One endpoint, under the floor of five, and deliberately so: it is the whole of the surface. The scenario class is A TOKEN THAT IS THE WHOLE OF ITS AUTHORITY: it is opened from an email by somebody who may not be signed in, so what it names and what it can do must both be narrow, and following it twice must do what following it once did.

**Personas:** 🧪 QA · 🌐 API · 💰 Finance

**Current state:** Phase 3 · lane L2 storefront-commerce · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/notifications/opt-out.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /notifications/opt-out/{token}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A valid token switches the account's marketing group off on every channel kind and touches no other group; the account's own preferences read it back.
2. Following the link a second time answers the same and writes the same rows.
3. A forged signature, another account's signature, a string that is no token and a token for an account that is gone each redirect with `status=invalid` and write nothing.
4. The answer is a 302 to the storefront, never JSON, for a valid and an invalid token alike; the endpoint takes the public-unauthenticated rate-limit tier.
5. The next marketing message to that account is recorded SKIPPED with the reason, and its reminder occurrence says the same (`reminder-delivery.test.ts`).

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L2 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.208 — The scheduled reminders an operator switches and times `effort:S` · deps: T30.6

**Goal / why:** The four reminders ship switched off, and nothing but the database could switch one on (#1333). Four endpoints, under the floor of five: the list, one, the write and the occurrences are the whole of the surface. The scenario class is A SETTING THE NEXT SCAN READS: each write ends at `scanDueReminders`, since a switch that is stored and not obeyed is the defect these routes exist to end. The occurrences name subjects of every organisation and are the platform's to read.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 5 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` and 3 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/notification-reminders.routes.ts` · `src/routes/admin/notification-providers.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/notifications/providers/`
- [ ] `GET /admin/notifications/reminders/`
- [ ] `GET /admin/notifications/reminders/{key}`
- [ ] `PATCH /admin/notifications/reminders/{key}`
- [ ] `GET /admin/notifications/reminders/{key}/occurrences`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A reminder switched on is claimed for by the next scan, and one left off is not, for the same overdue subject.
2. Offsets are stored ascending and each once; a repeated offset is refused, and the scan reads the offsets as stored.
3. A reminder that is on has an offset to fire at, refused in one request and across two; one that keeps its own timing is switched and takes no offsets.
4. Every write is audited with the three settings before and after.
5. A reminder whose scanner no enabled unit runs is not listed, and reading or setting it is the 404 of a key nobody defined.
6. The occurrences are paged, narrowed by status, carry the reason of a skipped or cancelled one, and are refused to an operator of one organisation.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.209 — Documents a person accepts, and the record that they did `effort:M` · deps: T30.6

**Goal / why:** The texts an instance asks its users to accept (M80 T80.15): the panel's documents and versions, the public read of the current text, a person's own standing and their acceptance. The scenario class is A RECORD THAT MUST STAY TRUE: a published version is what somebody accepted, so the tests that matter are refusals: a published text edited, a version accepted that is not the one in force, a draft served as current, an acceptance written for somebody else.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 10 endpoints. Every one already has a scenario document. 7 already reached by a test under `test/endpoint/` and 3 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/documents/documents.routes.ts` · `src/routes/account/me-documents.routes.ts` · `src/routes/admin/documents.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /documents/{key}`
- [ ] `GET /me/documents`
- [ ] `POST /me/documents/{key}/accept`
- [ ] `GET /admin/documents/`
- [ ] `POST /admin/documents/`
- [ ] `GET /admin/documents/{key}`
- [ ] `PATCH /admin/documents/{key}`
- [ ] `POST /admin/documents/{key}/versions`
- [ ] `PATCH /admin/documents/{key}/versions/{version}`
- [ ] `POST /admin/documents/{key}/versions/{version}/publish`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A published version cannot be edited, in its text or its date, and the stored row is unchanged after the refusal.
2. The current version is the published one whose effective date passed last: not the newest, never a draft, and a scheduled one only from its date.
3. An acceptance is of the current version only; an older, a future or an unknown version is refused and writes nothing.
4. A newer version taking effect shows the old acceptance and owes the new one.
5. An unknown document, a draft and a scheduled version answer the public read with one identical 404.
6. Nobody accepts for somebody else: the body cannot name a person, and a support session is refused.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.210 — Wallet top-up products, and the receipt that confirms one `effort:M` · deps: T30.6

**Goal / why:** A top-up bought as a product somewhere the server does not control (M80 T80.5): the panel's products, the public list of what is on sale, and the confirm that takes a store's receipt. The scenario class is A CLIENT'S WORD IS NOT A PAYMENT: the receipt goes to the product's receipt provider and the store's answer decides, so the tests that matter are the ones where the client is wrong or lying, and each asserts the balance.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/wallet/wallet-top-up-products.routes.ts` · `src/routes/admin/wallet-top-up-products.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /me/wallets/{id}/deposits/{depositId}/confirm`
- [ ] `GET /wallet/top-up-products`
- [ ] `GET /admin/wallet/top-up-products/`
- [ ] `POST /admin/wallet/top-up-products/`
- [ ] `GET /admin/wallet/top-up-products/{key}`
- [ ] `PATCH /admin/wallet/top-up-products/{key}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A receipt the store does not know, or a store that cannot be asked, credits nothing and leaves the deposit open for another try.
2. A receipt for another product, or carrying another person's payload, is refused and credits nothing.
3. One purchase credits one deposit: the same receipt again answers the same deposit and writes no second entry, and on a second deposit it is refused.
4. The receipt is never stored: the row keeps a hash of the purchase and the store's purchase id.
5. A product is switched on only while a composed module declares its receipt provider, on create and on every later change, and is listed publicly only under the same condition.
6. A refund the store reports later debits the credit again, or freezes the wallet where it was already spent; nothing goes below zero and an operator is told once.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.211 — The real-time transports `effort:M` · deps: T30.6

**Goal / why:** What happens as it happens (M81 T81.3): the Server-Sent Events stream and the same log read by HTTP. The scenario class is A STREAM FAILS SILENTLY: a missed event, a repeated one and another person's topic all answer 200, so the tests that matter read a real response from a listening app and count what arrived. With M81 T81.5, the same over a WebSocket and the ticket that opens one: there the quiet failure is a handshake that trusts a cookie whatever page sent it, and a credential in a URL that outlives its use. With M81 T81.4, the ceilings and the shutdown: there the quiet failure is a count that holds in one process and not across two, and a deploy that waits on a client.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/realtime/realtime.routes.ts` · `src/routes/admin/realtime.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /realtime/probe`
- [ ] `GET /realtime/sse`
- [ ] `POST /realtime/tickets`
- [ ] `GET /realtime/topics/{topic}/events`
- [ ] `GET /realtime/ws`
- [ ] `GET /admin/realtime/`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A person's connections are counted across processes: openings at once through two apps let in exactly the ceiling, and a process that died stops counting within three heartbeats.
2. A stopping process tells every connection `rt.shutdown` with a retry of its own between one and five seconds, ends it, and `close()` returns without waiting on any client.
3. Without `realtime:view` the operator's view refuses; with it the answering process's counts equal its hub's, and no topic or person is in the answer.
4. A reader that reconnects with the last id it saw is handed what it missed once each, per topic, then what is live.
5. An event published between the subscription and the backlog read arrives exactly once.
6. A topic that may not be read and one that does not exist are the same answer, byte for byte but for the name, on the stream and by HTTP.
7. A reader that stops reading is disconnected, and what waited for it never passed the queue's limit.
8. A connection ends when its access token does, and within one recheck of its account being deactivated.
9. A hub holds two Redis connections whatever the number of clients.
10. A socket is sent what an event stream of the same topic is sent, with an equal cursor, and a topic subscribed later resumes from its cursor without disturbing the others.
11. A browser's handshake from an origin that is not allowed is refused before the upgrade, whatever credential came with it.
12. A ticket opens one connection as the person it was issued to; spent, lapsed and unknown are one 401, and no log line holds one.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.212 — A payment for any module's record `effort:M` · deps: T30.6

**Goal / why:** Paying for a record a module declared payable (M81 T81.8): the methods, the start, the person's own payments, an offline receipt, and the browser's return from a gateway. The scenario class is NOBODY'S WORD IS A PAYMENT: the client names a record and never an amount, a return's query is checked with the gateway, a receipt is a claim an operator decides, and every confirmation is compared with what the attempt was opened for.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` and 1 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/payments/payments.routes.ts` · `src/routes/payments/me-payments.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/payments/`
- [ ] `POST /me/payments/`
- [ ] `GET /me/payments/{id}`
- [ ] `POST /me/payments/{id}/cancel`
- [ ] `POST /me/payments/{id}/receipt`
- [ ] `POST /me/payments/{id}/receipt/upload`
- [ ] `GET /payments/methods`
- [ ] `GET /payments/redirect/{providerKey}`
- [ ] `GET /payments/return/{providerKey}`
- [ ] `POST /payments/return/{providerKey}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The amount of an attempt is what the record owes, read from the module that owns it; the request carries none.
2. A confirmation naming another amount, another currency or no amount settles nothing, flags the attempt and tells ops once, on every path a confirmation arrives by.
3. One attempt is settled once: a repeated return, webhook or approval tells the record's module exactly once.
4. Another person's record, and another person's payment, are the documented 404 and write nothing.
5. A receipt is stored privately, bound to the payment it was uploaded for, and cannot be claimed on another payment, by another person, or twice.
6. With the `payments` feature off every route of the bundle answers 404 and writes nothing.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.213 — What a person bought: a wallet's deposits, read back `effort:S` · deps: T30.6

**Goal / why:** The purchase history (M81 T81.10): a person's deposits into one wallet and the staff's list of every wallet's, by cursor, and one deposit at each door. The scenario class is A HISTORY SAYS WHAT HAPPENED THEN: the product is named and priced as it was when the deposit was opened, the payment's tracking code, status and refusal are another module's rows asked once a page, and a deposit is found inside the wallet the path names.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 5 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` and 2 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/wallet-deposits.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/wallets/{id}/deposits`
- [ ] `GET /me/wallets/{id}/deposits/{depositId}`
- [ ] `GET /admin/wallet/deposits/`
- [ ] `GET /admin/wallet/deposits/{id}`
- [ ] `GET /admin/wallet/deposits/count`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The four states a purchase ends in are each reached through the product's own door, and read back with both amounts: what is credited and what was paid.
2. The list is newest first by a total order and pages by cursor without a repeat, across deposits opened at one instant and one opened between two pages.
3. A product renamed or repriced after a purchase does not change what the history says was bought.
4. Where no module takes payments the same rows are read, with what the wallet itself holds and no payment.
5. Another person's wallet, and a deposit named under a wallet it is not in, are the documented 404, whichever of the two ids is the caller's own.
6. Every staff filter is shown with rows on both sides of it; without `wallet_deposits.list` the list is 403, and the narrow grant opens no account.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.214 — Outside identities: the hand-off door and a person's own identities `effort:S` · deps: T30.6

**Goal / why:** A person as another system knows them (M81 T81.11): the single-use code a module was issued for a person it verified, exchanged for a session, and the person's own list of identities with the way to remove one. The scenario class is A CREDENTIAL THAT TRAVELS THROUGH A CHAT: it is spent by one conditional write, worth nothing at rest, answered one way for every reason it is refused, and never stands in for a second factor.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 4 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/identity.routes.ts` · `src/routes/admin/user-identities.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /auth/handoff`
- [ ] `GET /me/identities`
- [ ] `DELETE /me/identities/{provider}`
- [ ] `DELETE /admin/users/{id}/identities/{provider}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A code is exchanged once: the second exchange is the documented 401 and issues no session, and the statement that spends it spends nothing the second time.
2. A spent, an expired and an unknown code, and a good code for an account that may not sign in, are one answer, byte for byte.
3. No column of the hand-off's row or of the audit log holds the code.
4. An account with a second factor is answered the challenge and holds no session.
5. A person reads their own identities and nobody's subject, and cannot remove an identity that is another person's.
6. The last thing an account is reached by is not removed, and is removed once the account has an email address or a phone number.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.215 — One account from two: an operator's merge `effort:S` · deps: T30.6

**Goal / why:** One account absorbing another (M81 T81.12): a person's rows and balance moved, an account closed for good, in one transaction and on an operator's judgement. The scenario class is AN ACT THAT IS NOT UNDONE: every refusal is shown to have written nothing, table by table, and the merge that succeeds is read back row by row.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/user-merge.routes.ts` · `src/routes/admin/user-sessions.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/users/{id}/absorb`
- [ ] `POST /admin/users/{id}/phone-override`
- [ ] `DELETE /admin/users/{id}/second-factor`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Without `users:merge`, and with it but without a fresh step-up, the route refuses and no table changed; `users:manage` alone does not reach it.
2. The operator's own account, an administrator on either side, a closed account and an account already absorbed elsewhere are the documented 403, and no table changed.
3. A hold on the absorbed account's balance is the documented 409 naming its reason, and no table changed.
4. A merge that succeeds is read back: the balance through the ledger's two entries, the tombstone that names its survivor, the ended sessions, and one audit entry with both ids, the operator and the reason.
5. Asked again for the same pair it answers `absorbed: false` and no table changed.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.216 — Service clients at the desk: a caller that is not a person, and its keys `effort:M` · deps: T30.6

**Goal / why:** The outside services that call this API with a key of their own (M81 T81.13), as an operator manages them: a client, what it may do, and the keys it is issued and loses. The scenario class is A SECRET ANSWERED ONCE: the whole key is in the response that issued it and nowhere else, which is asserted in the table, in the audit log and in every later read, by value and by property name.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 6 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` and 4 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/service-clients.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/service-clients/`
- [ ] `POST /admin/service-clients/`
- [ ] `GET /admin/service-clients/{id}`
- [ ] `PATCH /admin/service-clients/{id}`
- [ ] `POST /admin/service-clients/{id}/keys`
- [ ] `DELETE /admin/service-clients/{id}/keys/{keyId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Without `service_clients:manage` all six refuse; with it and without a fresh step-up the four writes refuse and the two reads are served; in both cases no table changed.
2. The response that issues a key is the only place its secret appears: the table holds its hash, the audit entry its prefix, and no later read of the client or of the list holds either, by value or by property name.
3. A client holds at most two live keys: the third is the documented 409, three requests at once leave two rows, and an expired key does not count.
4. A scope no composed module declares is the documented 422 at creation and by a change, and nothing is written.
5. A change takes effect on the client's next request: a client disabled at the desk is refused at the door, and none of its keys is revoked.
6. A revoked key is refused from the next request and its row is kept; asked again the route answers the same body and records nothing; another client's key is a 404.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.217 — Broadcasts at the desk: one message to an audience, and what became of it `effort:M` · deps: T30.6

**Goal / why:** One message an operator decides to send to many accounts (M81 T81.17): drafted, previewed to the operator alone, sent once, stopped, and read back as counts. The scenario class is A WRITE WHOSE EFFECT IS ELSEWHERE AND LATER: `send` answers before anybody is written to, so its tests read the deliveries, and the counts are asserted against those rows and never against the response that reported them.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` and 8 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/broadcasts.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/broadcasts/`
- [ ] `POST /admin/broadcasts/`
- [ ] `GET /admin/broadcasts/{id}`
- [ ] `PATCH /admin/broadcasts/{id}`
- [ ] `DELETE /admin/broadcasts/{id}`
- [ ] `POST /admin/broadcasts/{id}/cancel`
- [ ] `GET /admin/broadcasts/{id}/deliveries`
- [ ] `GET /admin/broadcasts/{id}/message`
- [ ] `POST /admin/broadcasts/{id}/preview`
- [ ] `POST /admin/broadcasts/{id}/send`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Without `broadcasts:manage` all eight refuse; with it and without a fresh step-up `send` refuses and the other seven are served; in both cases no table changed.
2. `send` without an `Idempotency-Key` is refused; twice with one key the second is the first's answer; twice at once one is the documented 409, and in every case one fan-out job is enqueued.
3. A draft naming an audience no composed module declares, a channel that is not usable, or content the channel's kind does not carry is the documented 422, and nothing is written.
4. `preview` enqueues exactly one delivery, to the acting operator, marked as a test, and no delivery carries the broadcast's id.
5. After `cancel` no waiting delivery of the broadcast remains, the status is `CANCELLED`, and the counts read are the rows' own; asked again it answers the same and records nothing.
6. The counts and the failures list are the deliveries': a failure is listed with the provider's class, and a person is named by account id, never by address.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.218 — A customer's own password: set, replace, remove `effort:S` · deps: T30.6

**Goal / why:** A password on a customer's account (M81 T81.14): the write that gives one or replaces it, the removal, and the one fact a settings screen reads. The scenario class is A PROOF THAT DEPENDS ON WHAT THE ACCOUNT ALREADY HAS: the current password where there is one, a recent re-authentication where there is none, and neither for an operator.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/services/auth/customer-password.service.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/security/`
- [ ] `PUT /me/security/password`
- [ ] `DELETE /me/security/password`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An account with no password and no step-up is the documented 403 and holds no hash afterwards; another account's step-up is no proof.
2. A wrong current password is the documented 401, changes neither the hash nor its date, and is a failed attempt in the sign-in ledger; after the instance's limit the right password is refused from that address and accepted from another.
3. A password the policy refuses is the documented 422 with the rule's own key, and nothing is written.
4. A change ends every other session of the account at once, asserted by using their tokens, and keeps the acting one; a removal ends none.
5. Where `password` is not in `auth_methods` the write and the removal are 404, nobody signed in is 401, and the read still answers.
6. An operator's hash is the same before and after both writes, whatever the request carries.
7. A removal is the documented 409 where no sign-in code could reach the account, and removes the earlier hashes with the current one where it could.
8. No audit entry, notification or response holds a password or a hash.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.219 — Outbound webhooks at the desk: a URL subscribed to domain events, and its secret `effort:M` · deps: T30.6

**Goal / why:** The URLs this server tells of the instance's events (#1246), as an operator manages them. The scenario class is A CHANNEL OUT OF THE INSTANCE: what a URL may be is refused at the desk for every private or local host, the secret is answered once, and every route is the instance's, refused to an operator acting in an organisation before any row is read.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/`, 4 reached only from elsewhere in the suite and 4 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/webhooks.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/webhooks/`
- [ ] `POST /admin/webhooks/`
- [ ] `GET /admin/webhooks/{id}`
- [ ] `PATCH /admin/webhooks/{id}`
- [ ] `DELETE /admin/webhooks/{id}`
- [ ] `GET /admin/webhooks/{id}/deliveries`
- [ ] `POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend`
- [ ] `POST /admin/webhooks/{id}/rotate-secret`
- [ ] `POST /admin/webhooks/{id}/test`
- [ ] `GET /admin/webhooks/events`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Without `webhooks:manage` every route refuses; with it and without a fresh step-up the writes refuse and the reads are served; in both cases no table changed.
2. An operator acting in an organisation, holding the capability there, is the documented 403 on every route, for an id that exists and one that does not; holding it `:all_orgs`, served.
3. A URL that is not https, carries credentials, or names a private, loopback, link-local or local host is the documented 422 at creation and by a change, and nothing is written.
4. The response that makes a subscription is the only place its secret appears: the table holds it sealed, and no later read or audit entry holds any part of it; the audit entry names the receiver by host.
5. Switching a subscription on again clears why the system switched it off and since when it failed.
6. Deleting a subscription deletes its log; a second delete is a 404.
7. A subscription's deliveries list only its own, newest first, by status and by event, and never their payload.
8. A re-send puts a delivered or failed delivery back for a new round under a job of its own and the same event id; while it is pending, or its subscription is off, it is the documented 409 and nothing is written or sent.
9. A rotation answers the new secret once, keeps the one before signing for 24 hours (none with `expirePrevious`), holds neither in the audit entry, and is the documented 409 when another rotation replaced the secret it read.
10. A test event is a delivery of `webhook.test` naming only the subscription, with an event id of its own; refused while the subscription is off.
11. The event catalogue lists every event composed here with its payload's schema and the test event, which no subscription may name; the API document's `webhooks` carry the same events, each the envelope around its payload's schema.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.220 — Counting the shelf: a stocktake opened, counted, closed or abandoned `effort:S` · deps: T30.6

**Goal / why:** Counting what is on the shelf while it is being sold (M67 T67.4, D5 of #1470). The scenario class is TWO PEOPLE AND ONE DOCUMENT: whoever counts may not close, and a count, a close and a sale may land at once.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 10 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` and 5 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/stocktakes.routes.ts` · `src/routes/admin/inventory.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/inventory/stocktakes`
- [ ] `POST /admin/inventory/stocktakes`
- [ ] `GET /admin/inventory/stocktakes/{id}`
- [ ] `POST /admin/inventory/stocktakes/{id}/abandon`
- [ ] `POST /admin/inventory/stocktakes/{id}/complete`
- [ ] `PUT /admin/inventory/stocktakes/{id}/counts`
- [ ] `GET /admin/inventory/stocktakes/{id}/lines`
- [ ] `POST /admin/inventory/transfers`
- [ ] `GET /admin/inventory/units/{id}/movements`
- [ ] `POST /admin/inventory/units/{id}/movements`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A stocktake's counts are recorded whole or not at all, and never after its close; of two closes at once one is the documented 409 and the adjustment is written once.
2. Whoever may count may not close: `stocktake:manage` is refused the close, and nothing is adjusted.
3. A close puts found stock on sale and takes an empty shelf off it, and leaves a held unit held.
4. Every route is refused as if there were no such stocktake to an operator of another organisation, and nothing is written.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.221 — The bots at the desk: what a messenger posted, and where it posts `effort:S` · deps: T30.6

**Goal / why:** What the opt-in `chat_bots` module shows an operator (D11 of #1470): a messenger's updates and what became of each, and the webhook a messenger posts them to. The scenario class is WHAT IS NOT SAID: no answer holds what a person wrote, the chat, a token or the secret.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 4 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/`, 1 reached only from elsewhere in the suite and 2 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/chat-bots.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/chat-bots/channels/{channelId}/webhook`
- [ ] `GET /admin/chat-bots/updates`
- [ ] `POST /admin/chat-bots/updates/{id}/retry`
- [ ] `POST /admin/chat-bots/updates/{id}/settle`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The list narrows by channel, by account and by status, with rows on both sides of each, and holds neither the payload nor the chat.
2. Registering answers the address without the secret, the messenger is told a new secret each time, and the stored one is boxed.
3. A channel that is not a bot's is the documented 404, and a messenger that refuses leaves the channel's configuration as it was.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.222 — The library's words and folders: alt text, title, caption and a folder `effort:S` · deps: T30.6

**Goal / why:** What a person writes about a file and where they file it (#1470 D3). The scenario classes are A MAP BY LOCALE (a map that is sent replaces the stored one, a locale the instance has not enabled is refused whole) and AN ORGANISATION'S OWN LIBRARY (the folders, the search and the edit never reach another organisation's asset).

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/media.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `PATCH /admin/media/{id}`
- [ ] `GET /admin/media/folders`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An edit changes the asset's alt text, title, caption and folder and nothing about its bytes, name or renditions; the read-back, the list and the folder list agree.
2. A text under a locale the instance has not enabled is the documented 422 naming it, and nothing is written, the folder included.
3. The audit entry names the fields that changed and never a text; a write that changes nothing records none.
4. The folders list counts the acting organisation's assets only; a word, a folder or a type never finds another organisation's asset.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.223 — Invoices and credit notes at the desk `effort:M` · deps: T30.6

**Goal / why:** The fiscal documents across orders (#1470 D1). The scenario class is A DOCUMENT HAS NO ORGANISATION OF ITS OWN: it belongs to its order's, so every read and the work a request starts are narrowed through the order, and another organisation's document is the 404 of an unknown id before any render is queued.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 4 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` and 3 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/fiscal-documents.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/fiscal-documents/`
- [ ] `GET /admin/fiscal-documents/{id}`
- [ ] `GET /admin/fiscal-documents/{id}/pdf`
- [ ] `POST /admin/fiscal-documents/{id}/render`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The list, the count and the search show the acting organisation's documents only; another organisation's document is the 404 of an unknown id on the read, the PDF and the render, and the PDF and the render start no work for it.
2. A PDF is sent through the API from private storage, with no address of the file anywhere in the answer; a page not yet rendered is the documented 202 with the state.
3. A render request queues a FAILED page once, answers a READY one as it is, and records who asked without the failure's text.
4. The permission is the orders': list and view read, edit asks for work, and a role without orders is refused on all four.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.224 — The delivery log: what the instance sent, to whom, and how it went `effort:S` · deps: T30.6

**Goal / why:** The instance's outbox as an operator reads it (#1470 D2). The scenario class is WHAT A LOG MUST NOT GIVE BACK: the address is masked, a failure text that quotes it is masked too, the message is not there, and the log is the instance's so an operator of another organisation is refused before any row is read.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 2 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` and 1 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/notification-deliveries.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/notifications/deliveries/`
- [ ] `GET /admin/notifications/deliveries/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. No answer holds an address unmasked, in a row, in an attempt or in a failure text, and none holds a message.
2. An operator acting in another organisation is the documented 403 for a delivery that exists and one that does not, and the list shows them nothing.
3. Every filter narrows the rows and the total together; an undeclared sort, an unknown status and a filter by address are refused naming the parameter.
4. There is no operation that sends a delivery again.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.225 — One audit entry, and the audit log as a file `effort:S` · deps: T30.6

**Goal / why:** The audit trail by id and by export (#1470 D15). The scenario class is A DOOR NO WIDER THAN THE LIST: an entry of another organisation is the 404 of an unknown id, and the exporter narrows by the same rule although the engine gives it no organisation predicate.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/audit-logs.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/audit-logs/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An entry outside the operator's reach is indistinguishable from an unknown id; the root reads every entry.
2. The export writes the acting organisation's entries and no other's, and the root's every one.
3. The actor, the acting operator and the metadata are written only for a holder of the personal-columns permission, and asked for by name without it is refused and writes no job.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.226 — Every customer's memberships in one list `effort:S` · deps: T30.6

**Goal / why:** The memberships across customers (#1470 D8). The scenario class is A ROW WHOSE ORGANISATION IS ITS PARENT'S: a subscription belongs to its plan's organisation, so the list narrows through the plan, and a plan of another organisation named in a filter matches nothing.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/memberships.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/memberships/`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The list, its count and every filter show the acting organisation's plans' memberships only; another organisation's plan id matches nothing.
2. `expiringBefore` selects the memberships that end earlier, never one with no end, and composes with the status filter; a value that is not a date-time is refused naming the parameter.
3. A row names the customer by id and no more: no address, no grant reason.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.227 — The privacy requests list `effort:S` · deps: T30.6

**Goal / why:** The data exports and postponed erasures an operator can see (#1470 D10). The scenario class is AN INSTANCE'S TABLE READ FROM AN ORGANISATION: both tables are the instance's, so an operator acting in another organisation is refused, and the erasure's subject is masked.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/privacy.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/privacy/requests`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The list merges exports and postponed erasures newest first and counts both; the filters narrow the count.
2. An operator acting in another organisation is refused with `privacy.requests_instance_only` and sees no row.
3. An erasure's subject is masked and no full address is in the response.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.228 — Tax rows by id, and a tax zone or rate deleted `effort:S` · deps: T30.6

**Goal / why:** The single reads and the deletes the tax desk lacked (#1470 D7, F-213). The scenario class is A DELETE THE DATABASE WOULD REFUSE: a zone a rate names is a 409 the service raises first, and the default zone is kept.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/tax.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/tax/classes/{id}`
- [ ] `DELETE /admin/tax/classes/{id}`
- [ ] `GET /admin/tax/rates/{id}`
- [ ] `DELETE /admin/tax/rates/{id}`
- [ ] `GET /admin/tax/zones/{id}`
- [ ] `DELETE /admin/tax/zones/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Each single read equals its list row, and an unknown id is a 404.
2. A zone no rate names is deleted with a `tax_zone.delete` audit row; one a rate names, or the default, is refused and writes none.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.229 — A campaign, a customer group and a price list by id `effort:S` · deps: T30.6

**Goal / why:** The single reads the panel needs to open a record from a link (#129). The scenario class is A READ OF ONE ROW THAT MUST SAY WHAT ITS LIST SAYS: the item equals the list's, and an unknown id is a 404 rather than an empty answer.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/campaigns.routes.ts` · `src/routes/admin/customer-groups.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/campaigns/{id}`
- [ ] `GET /admin/commerce/groups/{id}`
- [ ] `GET /admin/commerce/price-lists/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Each single read equals its list row, and an unknown id is a 404.
2. Each is behind the permission of its list, not of the writes beside it.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.230 — A newsletter subscriber by id `effort:S` · deps: T30.6

**Goal / why:** The single read of one subscriber (#20, 1470 D7). The scenario class is A ROW WITH SECRETS BESIDE ITS FACTS: the answer is the list row and never a token hash, under the list's permission and the list's reach.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/modules/engagement/newsletter/routes/admin-newsletter.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/newsletter/subscribers/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The read equals the list's row for the same subscriber, and no token hash appears in it.
2. An unknown id is a 404; a caller without the list's permission is refused whatever the id.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.231 — Storage locations: a credential that never comes out, and a bucket that cannot move `effort:M` · deps: T30.6

**Goal / why:** Where the instance's files live (#158, ADR D-010). The scenario class is A LOCATION ROWS ALREADY NAME: a stored object's row records its location by name, so a change of bucket or endpoint under that name, a removal, or a public flag over private files would strand or expose files that the database still says are there. The credential is write-only.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 7 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/`, 2 reached only from elsewhere in the suite and 3 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/storage.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/storage/locations`
- [ ] `POST /admin/storage/locations`
- [ ] `PATCH /admin/storage/locations/{name}`
- [ ] `DELETE /admin/storage/locations/{name}`
- [ ] `POST /admin/storage/locations/{name}/test`
- [ ] `PUT /admin/storage/private-location`
- [ ] `GET /admin/storage/status`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. No response contains the secret access key or the sealed blob, asserted over the bytes.
2. A location that holds objects keeps its endpoint and bucket, and cannot be removed.
3. A location that holds or receives private files cannot be declared public, and the private location is never a public one.
4. A company's operator is refused on every route, whatever their role grants there.
5. Every change and every connection test writes an audit row, with a credential only as its fingerprint.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.232 — Storage migrations: a file moves only when its copy is proven, and the source stays `effort:M` · deps: T30.6

**Goal / why:** Moving the instance's files between locations (#158 B and C, ADR D-010). The scenario class is A ROW MOVED BEFORE ITS BYTES: a row that names the target while the target lacks the object, or holds other bytes, is a file lost while the database says it is there.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 7 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` and 5 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/storage.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `PUT /admin/storage/fallback`
- [ ] `GET /admin/storage/migrations`
- [ ] `POST /admin/storage/migrations`
- [ ] `GET /admin/storage/migrations/{id}`
- [ ] `POST /admin/storage/migrations/{id}/cancel`
- [ ] `POST /admin/storage/migrations/{id}/delete-source`
- [ ] `PUT /admin/storage/mirror`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A row moves only after every object of it was copied and read back with the same SHA-256.
2. A different object at the target is never overwritten, and a row that changes mid-copy is taken again.
3. The source is never deleted by the migration; its removal is a separate, audited step that keeps any key a row there still names.
4. A private file never reaches a public location, by a migration or by the mirror.
5. The fallback answers only a missing object, never a refusal, and every use is counted.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.233 — The stock locations `effort:S` · deps: T30.6

**Goal / why:** The list a stock transfer picks its two locations from (#172). The scenario class is A PICKER THAT OFFERS ONLY WHAT THE WRITE ACCEPTS: a location of another organisation, which the transfer refuses with 404, is never listed.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/inventory.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/inventory/locations`
- [ ] `GET /admin/inventory/units/{id}/locations`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The default location is first, and every location of the operator's organisations is listed.
2. A company's operator is shown that company's locations only.
3. What a location holds of a unit is the figure a transfer checks its source against.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.234 — A person's own private files `effort:S` · deps: T30.6

**Goal / why:** A signed link to a private file the caller owns (#178, ADR D-010). The scenario class is OWNERSHIP DECIDED BEFORE ANY OTHER ANSWER: a stranger's file, and one of the caller's attached to somebody else's record, are the 404 of a file that does not exist.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/account/me-media.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /me/media/{id}/private-link`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Only the uploader, through an upload door, while every record that uses the file is theirs.
2. Neither the mint nor the download writes an audit row.
3. A link minted before the file was attached to somebody else's record stops opening.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.235 — The instance's languages `effort:S` · deps: T30.6

**Goal / why:** Which languages the instance offers and which is the default (#20 D14, ADR D-012 D). The scenario class is A PAIR HALF WRITTEN: an enabled set without its default, or a default outside the set, at either door that writes them.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/i18n.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/i18n/locales`
- [ ] `PUT /admin/i18n/locales`
- [ ] `GET /admin/i18n/locales/impact`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The enabled set and the default change together or not at all, and the settings PATCH refuses what the language write refuses.
2. Disabling a language deletes nothing, and the catalogue coverage of fa is complete.
3. A company's operator is refused, whatever their role there grants.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.236 — The public place tree `effort:S` · deps: T30.6

**Goal / why:** The lists an address form walks below the provinces, and the search a customer types into. The scenario class is A PICKER THAT OFFERS ONLY WHAT THE ADDRESS CHECK ACCEPTS: a retired place, and everything under it, is neither listed, found nor served by id.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 3 · lane L1 public-read · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/reference/reference.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /reference/divisions`
- [ ] `GET /reference/divisions/{id}`
- [ ] `GET /reference/divisions/search`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Names, ancestors included, are in the request's language, else the default one, else the base name.
2. A search needs a scope (a country or a place), and a place outside the country it names is refused.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L1 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.237 — The division packs `effort:S` · deps: T30.6

**Goal / why:** A country's places, installed, updated and uninstalled a pack at a time by a job. The scenario class is AN OPERATOR'S EDIT OUTLIVES THE DATA'S NEXT VERSION: a place renamed, translated, moved or deleted in the panel stays so through every update, and an uninstall never deletes a place something still names.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 4 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` and 3 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/division-packs.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/division-packs/`
- [ ] `GET /admin/division-packs/{key}`
- [ ] `POST /admin/division-packs/{key}/install`
- [ ] `POST /admin/division-packs/{key}/uninstall`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The provinces a pack binds by ISO code are never duplicated, and an uninstall leaves them.
2. A dry run of an uninstall writes nothing and says what would be deleted and retired, and why.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.238 — Departments: an organisation's teams, and who is on them `effort:M` · deps: T30.6

**Goal / why:** The teams a desk routes work to (#181, ADR D-011), in the kernel because more than one module routes by them. The scenario class is A PLACE THAT OUTLIVES ITS GRANT: a person stays on a team while their membership is suspended or expired, and the read every reach decision makes must leave them out until it is lifted.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 9 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/`, 3 reached only from elsewhere in the suite and 4 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/departments.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/departments/`
- [ ] `POST /admin/departments/`
- [ ] `GET /admin/departments/{id}`
- [ ] `PATCH /admin/departments/{id}`
- [ ] `DELETE /admin/departments/{id}`
- [ ] `GET /admin/departments/{id}/members`
- [ ] `POST /admin/departments/{id}/members`
- [ ] `PATCH /admin/departments/{id}/members/{userId}`
- [ ] `DELETE /admin/departments/{id}/members/{userId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Another organisation's team answers the same 404 body as one that does not exist, on all nine routes.
2. A team still referred to by a row whose key refuses the delete is the documented 409 naming the count, read off the database's own keys.
3. Only a person whose membership of the organisation is active and unexpired may be added; a suspended or expired membership makes the place inert, and lifting it restores it.
4. Removing a person from an organisation removes their places on its teams, and only its.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.239 — The system's messages, overridden `effort:M` · deps: T30.6

**Goal / why:** An operator's replacement for one sentence of the catalogues (#20 D14, ADR D-012 C and E). The scenario class is A SENTENCE THAT LOSES ITS DATA: an override missing a placeholder, carrying markup, or kept after an upgrade changed or removed what it replaced.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 4 endpoints. Every one already has a scenario document. 4 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/i18n.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/i18n/messages`
- [ ] `GET /admin/i18n/messages/{locale}/{key}`
- [ ] `PUT /admin/i18n/messages/{locale}/{key}`
- [ ] `DELETE /admin/i18n/messages/{locale}/{key}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An override answers in every process: at once in the one that wrote it, within two seconds elsewhere, and within thirty when the stamp is lost.
2. A placeholder missing or added, markup the base does not have, a key not in en, or a 5,001st override is refused, and nothing is stored.
3. An outdated override still answers; an orphaned or invalid one answers nowhere, and each is counted at the list's head and by quarkino doctor.
4. A removal is put back from the history, held to the rules as they stand now, and a company's operator is refused.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.240 — The helpdesk desk's reads: queues, counts, a conversation and its thread `effort:M` · deps: T30.6

**Goal / why:** What an operator reads at the helpdesk (#182 C5a, ADR D-011 §9.1), behind the opt-in `helpdesk` module. The scenario class is A ROW THAT EXISTS BESIDE THE ONES RETURNED: another organisation's, another team's, an unrouted one under `leads`, and one an `@own` grant does not reach must each be absent from the list and the counts, and the same 404 as a missing one on every route that names a conversation.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 9 endpoints. Every one already has a scenario document. 1 reached only from elsewhere in the suite and 8 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/admin-conversations.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/helpdesk/conversations`
- [ ] `GET /admin/helpdesk/conversations/{id}`
- [ ] `GET /admin/helpdesk/conversations/{id}/messages`
- [ ] `POST /admin/helpdesk/conversations/{id}/participants`
- [ ] `DELETE /admin/helpdesk/conversations/{id}/participants`
- [ ] `POST /admin/helpdesk/conversations/{id}/presence`
- [ ] `POST /admin/helpdesk/conversations/{id}/receipts`
- [ ] `POST /admin/helpdesk/conversations/bulk`
- [ ] `GET /admin/helpdesk/conversations/counts`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Each count equals the list's open total of the view of the same name.
2. A receipt only rises, is held at the conversation's last seq, and is read back as `readSeq` and `unread`.
3. Presence is held in Redis for 30 s and never in the database; `left` is never refused.
4. A meta-test fails on a handler that reaches a conversation other than through `findVisibleConversation`.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.241 — The helpdesk desk's writes: replies and notes, ownership, a ticket's fields `effort:M` · deps: T30.6

**Goal / why:** What an operator writes at the helpdesk (#182 C5b, ADR D-011 §9.1). The scenario class is TWO WRITERS ON ONE ROW: two operators claiming at once, a reply behind a requester's newer message, an edit against a version somebody else moved, and a status the ticket's machine refuses must each leave one consistent row and one record of what happened.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 10 endpoints. Every one already has a scenario document. 1 reached only from elsewhere in the suite and 9 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/admin-conversations.routes.ts` · `src/routes/helpdesk/admin-tickets.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `PATCH /admin/helpdesk/conversations/{id}`
- [ ] `POST /admin/helpdesk/conversations/{id}/assign`
- [ ] `POST /admin/helpdesk/conversations/{id}/claim`
- [ ] `POST /admin/helpdesk/conversations/{id}/messages`
- [ ] `PATCH /admin/helpdesk/conversations/{id}/messages/{mid}`
- [ ] `POST /admin/helpdesk/conversations/{id}/messages/{mid}/redact`
- [ ] `POST /admin/helpdesk/conversations/{id}/release`
- [ ] `POST /admin/helpdesk/conversations/{id}/spam`
- [ ] `POST /admin/helpdesk/tickets`
- [ ] `PATCH /admin/helpdesk/tickets/{conversationId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Two claims at once answer one 200 and one 409 `helpdesk.already_claimed`, with one owner and one event, proved by a rendezvous.
2. A note is never in the requester's copy of the thread, and a public reply never carries an operator's email.
3. A note is its author's to change for ten minutes and nobody else's; a public reply never is.
4. A redaction is audited with its reason and cannot be undone.
5. An assignment names only a person who may work the conversation on the team it ends up with.
6. A ticket's status moves only as C4's machine allows; `If-Match` refuses a stale write with 409.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.242 — The helpdesk: a signed-in requester's own tickets and files `effort:M` · deps: T30.6

**Goal / why:** A person's own support tickets (#182 C6, ADR D-011). The scenario class is WHOSE CONVERSATION THIS IS: a ticket is reached only through its requester's id, and another person's ticket, a note, and a file on a note answer what a missing one answers.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 9 endpoints. Every one already has a scenario document. 9 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/requester.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /me/helpdesk/attachments/{id}/link`
- [ ] `GET /me/helpdesk/tickets`
- [ ] `POST /me/helpdesk/tickets`
- [ ] `GET /me/helpdesk/tickets/{id}`
- [ ] `POST /me/helpdesk/tickets/{id}/attachments`
- [ ] `GET /me/helpdesk/tickets/{id}/messages`
- [ ] `POST /me/helpdesk/tickets/{id}/messages`
- [ ] `POST /me/helpdesk/tickets/{id}/receipts`
- [ ] `POST /me/helpdesk/tickets/{id}/solve`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Another requester's ticket, a guest's conversation and a missing one are the same 404 body on every route.
2. A thread never carries an internal note, an operator's id or address, or a visibility.
3. A ticket about an order goes to the order's organisation, and another person's order is the 404 of a missing one.
4. A retry with the same `clientMessageId` stores nothing and never moves the ticket twice; another account's key is 409.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.243 — The helpdesk: a guest's ticket through an emailed link `effort:S` · deps: T30.6

**Goal / why:** A person without an account (#182 C6). The scenario class is A LINK IS A CREDENTIAL: the token is stored hashed, travels in a fragment and a redacted header, and an unknown, revoked and expired link are one 401.

**Personas:** 🧪 QA · 🌐 API

**Current state:** Phase 3 · lane L7 platform-back-office · 6 endpoints. Every one already has a scenario document. 6 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/requester-guest.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /helpdesk/guest/attachments/{id}/link`
- [ ] `GET /helpdesk/guest/tickets/current`
- [ ] `GET /helpdesk/guest/tickets/current/messages`
- [ ] `POST /helpdesk/guest/tickets/current/messages`
- [ ] `POST /helpdesk/guest/tickets/current/receipts`
- [ ] `POST /helpdesk/tickets`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Opening answers 202 with one body whether or not the address has an account.
2. A revoked guest link closes the file links minted through it.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.244 — The terms of every vocabulary `effort:S` · deps: T30.6

**Goal / why:** A picker's list (#222): a term found by a part of its name without knowing its vocabulary.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** Phase 3 · lane L5 content-back-office · 1 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/terms.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/terms/`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. `isActive=true` keeps a term only while its vocabulary is in use too.
2. `displayName` is in the reader's language and `name` as it was written; only the second is searched.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L5 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.245 — The actions the audit log can hold `effort:S` · deps: T30.6

**Goal / why:** What a filter of the log offers (#222): every action a composed module declares, named in the reader's language.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 1 endpoints. Every one already has a scenario document. No test file in the suite reaches any of them — this bundle writes the first.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/audit-logs.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/audit-logs/actions`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. An action of a module that is not composed is not offered.
2. It answers what the log itself is readable by, and nothing about what was done.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.246 — A customer with no password: the step-up's phone code, and their own back-in-stock requests `effort:S` · deps: T30.6

**Goal / why:** An account made by a phone number, with no password and no address. The scenario class is OWNERSHIP BY THE SESSION: nothing in a request names an account or a number, the code goes only to the account's own verified phone, and a leave of a unit the account was not waiting for is the same 204 as one it was.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L3 identity · 3 endpoints. Every one already has a scenario document. 3 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/auth/me-security.routes.ts` · `src/routes/account/me-waitlist.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /me/security/step-up/phone-code`
- [ ] `GET /me/waitlist`
- [ ] `DELETE /me/waitlist/{productUnitId}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A number changed within the cooling-off window refuses the send and the step-up.
2. Another account's requests are never listed, and a leave never touches them.
3. An account made by a phone number waits with no address, one row per unit.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L3 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.247 — Admin gift packaging `effort:S` · deps: T30.6

**Goal / why:** The wrappings a basket may choose, each priced per currency. The scenario class is MONEY THAT MUST AGREE: the basket, the preview and the placed order charge the same sum.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/gift-packaging.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/gift-packaging/`
- [ ] `POST /admin/gift-packaging/`
- [ ] `GET /admin/gift-packaging/{id}`
- [ ] `PATCH /admin/gift-packaging/{id}`
- [ ] `DELETE /admin/gift-packaging/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A list of prices sent on an edit replaces the old one, and the answer says the active currencies the option is offered nowhere in.
2. An option switched off or removed leaves the baskets that chose it on their next read; a placed order keeps its packaging line.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.249 — The helpdesk: an agent's status and heartbeat, and how a team's queue is routed `effort:M` · deps: T30.6

**Goal / why:** Routing a team's queue (#182 C8, ADR D-011 §5.5). The scenario class is ONE CONVERSATION, ONE OWNER: two routing passes, a claim by hand and a pass at the same moment, and a member who leaves while owning work must each end with one owner who may work it, or none.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 5 endpoints. Every one already has a scenario document. 5 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/admin-agent.routes.ts` · `src/routes/helpdesk/admin-settings.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/helpdesk/departments/{id}/settings`
- [ ] `PUT /admin/helpdesk/departments/{id}/settings`
- [ ] `GET /admin/helpdesk/me`
- [ ] `POST /admin/helpdesk/me/heartbeat`
- [ ] `PUT /admin/helpdesk/me/status`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Two routing passes on one team at once make one assignment, proved by a rendezvous.
2. A claim by hand between a pass's pick and its write wins; the pass assigns nothing.
3. Presence lives in Redis with a 30 s life and never in the database.
4. A member who may no longer work a conversation has it given back to its team's queue.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.248 — The people of an organisation `effort:S` · deps: T30.6

**Goal / why:** Who dealt with the acting organisation (#222, D-013), and nothing of the accounts behind them.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security

**Current state:** Phase 3 · lane L7 platform-back-office · 2 endpoints. Every one already has a scenario document. 2 already reached by a test under `test/endpoint/` — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/admin/people.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/people/`
- [ ] `GET /admin/people/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. The answer is the same for an operator of the organisation and for one of the instance acting in it.
2. An address that is only on an account answers exactly as one nobody has.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L7 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.250 — The helpdesk: canned replies, and a guest's new link `effort:M` · deps: T30.6

**Goal / why:** An organisation's own answers, and a guest's way back in (#182 C11, ADR D-011 §9.1). The scenario class is WHOSE IS IT: a personal reply is its owner's alone, a shared one its organisation's or its team's, and a new link goes only to the address the conversation holds.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 5 endpoints. Every one already has a scenario document. 2 reached only from elsewhere in the suite and 3 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/admin-canned-replies.routes.ts` · `src/routes/helpdesk/admin-guest-link.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/helpdesk/canned-replies`
- [ ] `POST /admin/helpdesk/canned-replies`
- [ ] `PATCH /admin/helpdesk/canned-replies/{id}`
- [ ] `DELETE /admin/helpdesk/canned-replies/{id}`
- [ ] `POST /admin/helpdesk/tickets/{conversationId}/guest-link`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A placeholder is filled from the conversation, never from the requester's account.
2. A new link that was not emailed is dropped, and the guest's old link keeps working.
3. No organisation lists, uses or reuses another organisation's canned reply.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.251 — The helpdesk's chat widgets: their sites, their config and their signing secret `effort:M` · deps: T30.6

**Goal / why:** A widget faces the public internet (#183 D2, livechat-technical §2.2). The scenario class is THE EXACT ORIGIN AND THE SECRET SEEN ONCE: a lookalike, an http or a wildcard site is refused, another organisation's widget or team is the 404 of a missing one, and the signing secret appears in one answer only.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 6 endpoints. Every one already has a scenario document. No test file in the suite reaches any of them — this bundle writes the first.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/admin-widgets.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/helpdesk/widgets`
- [ ] `POST /admin/helpdesk/widgets`
- [ ] `GET /admin/helpdesk/widgets/{id}`
- [ ] `PATCH /admin/helpdesk/widgets/{id}`
- [ ] `DELETE /admin/helpdesk/widgets/{id}`
- [ ] `POST /admin/helpdesk/widgets/{id}/rotate-secret`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A site is stored as a browser sends Origin, so a page is matched by equality alone.
2. The signing secret is sealed on the row and in no list, read, audit row or log.
3. Making the secret needs a fresh step-up; the previous one stops verifying at once.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.252 — The helpdesk: a live chat's end, transfer and conversion to a ticket `effort:M` · deps: T30.6

**Goal / why:** A chat session's life once an agent has it (#183 D6, livechat-technical §4.5-4.6). The scenario class is ONE LIVE SESSION: an end, a transfer, a conversion, a reopen and the idle sweep on one conversation queue on its row lock, and each must leave at most one session not ended and the conversation with one owner, or none. Three endpoints, under the floor of five, because the rest of a chat's life (the visitor's end, the reopen, the idle sweep) is services D3's widget routes and the worker call, not routes of their own.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 3 endpoints. Every one already has a scenario document. No test file in the suite reaches any of them — this bundle writes the first.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/admin-chat.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/helpdesk/conversations/{id}/convert-to-ticket`
- [ ] `POST /admin/helpdesk/conversations/{id}/end`
- [ ] `POST /admin/helpdesk/conversations/{id}/transfer`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. Two transfers of one chat by its agent at once: one moves it, the other is 409, proved by a rendezvous.
2. A conversion racing an end leaves one ticket and the session ended once.
3. The idle sweep re-reads under the lock: a visitor's message committed meanwhile keeps the chat going.
4. A conversion copies no message: the ticket is the same conversation.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.253 — The chat widget's public API: the widget, its visitor, and a chat's thread `effort:L` · deps: T30.6

**Goal / why:** Public, unauthenticated routes a seller's site calls (#183 D3, livechat-technical §3.1). The scenario class is THE TOKEN ALONE: a visitor's token opens only that visitor's conversations naming no account, at this widget; a session counts only from the instance's own origins; the widget's sites get no credentialed CORS answer.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 9 endpoints. Every one already has a scenario document. 1 already reached by a test under `test/endpoint/` and 8 reached by nothing — read those before writing new files. Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches every route it names.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/widget-api.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /helpdesk/widgets/{key}`
- [ ] `GET /helpdesk/widgets/{key}/conversations`
- [ ] `POST /helpdesk/widgets/{key}/conversations`
- [ ] `GET /helpdesk/widgets/{key}/conversations/{id}`
- [ ] `GET /helpdesk/widgets/{key}/conversations/{id}/messages`
- [ ] `POST /helpdesk/widgets/{key}/conversations/{id}/messages`
- [ ] `POST /helpdesk/widgets/{key}/conversations/{id}/receipts`
- [ ] `POST /helpdesk/widgets/{key}/conversations/{id}/typing`
- [ ] `POST /helpdesk/widgets/{key}/visitors`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A linked visitor's token alone opens no account conversation, at any door.
2. A token in the query string or the body is never read.
3. Linking happens on an act, never on a page load.
4. A token idle past 90 days is the same 401 as an unknown one.
5. Two chats opened at once by one visitor make one, proved by a rendezvous.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.254 — The chat widget's public API: a chat's end, rating, transcript, files and live updates `effort:M` · deps: T30.6

**Goal / why:** What a widget visitor does around a chat (#183 D3). The scenario class is BOUNDED BY THE VISITOR: a rating once, after the end; a transcript only to the visitor's own kept address, within its limits; a file only in the visitor's own conversation; a realtime ticket naming only conversations the token alone may read.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 6 endpoints. Every one already has a scenario document. No test file in the suite reaches any of them — this bundle writes the first.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/widget-api.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /helpdesk/widgets/{key}/attachments/{id}/link`
- [ ] `POST /helpdesk/widgets/{key}/conversations/{id}/attachments`
- [ ] `POST /helpdesk/widgets/{key}/conversations/{id}/end`
- [ ] `POST /helpdesk/widgets/{key}/conversations/{id}/rating`
- [ ] `POST /helpdesk/widgets/{key}/conversations/{id}/transcript`
- [ ] `POST /helpdesk/widgets/{key}/realtime-tickets`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A transcript goes to the address kept on the visitor; another one is 409.
2. A rating is stored once, on an ended chat, and erased with the requester.
3. A realtime ticket never names a conversation that names an account.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.255 — The helpdesk's live signals: typing, and who is looking `effort:S` · deps: T30.6

**Goal / why:** Said live and kept nowhere (#183 D7, ADR D-011 K4). The scenario class is WHO IS TOLD: the desk by id and target, the requester by display name and only for a reply, and an operator out of scope neither told nor able to tell.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 1 endpoints. Every one already has a scenario document. No test file in the suite reaches any of them — this bundle writes the first.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/admin-conversations.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `POST /admin/helpdesk/conversations/{id}/typing`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A note's typing reaches the desk's live topic and never the requester's.
2. Nothing is written: no row, no topic log, and a reconnect with a cursor replays none of it.
3. With the realtime layer off the answer is still 204, nothing is said, and the no-op is counted.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

### T30.257 — The helpdesk's visitor bans `effort:S` · deps: T30.6

**Goal / why:** An organisation bans a widget visitor, and perhaps its address or the address's /64 (#183 D9). The scenario class is NO ORACLE: a banned party is answered exactly as an unknown token or a busy address is, no address is ever stored, and another organisation's ban or visitor is the 404 of a missing one. Three endpoints, under the floor of five, because a ban has nothing else beside it: the widget routes it changes are T30.253's and T30.254's.

**Personas:** 🧪 QA · 🌐 API · 🔒 Security · 💰 Finance

**Current state:** Phase 3 · lane L6 commerce-back-office · 3 endpoints. Every one already has a scenario document. No test file in the suite reaches any of them — this bundle writes the first.

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under `test/endpoint/`, and either a bench record or a stated `not-benchable` reason.

**Affected files (likely):** `src/routes/helpdesk/admin-bans.routes.ts` — plus new files under `test/endpoint/`, `docs/endpoints/scenarios/` and `docs/endpoints/perf/`.

**Sub-tasks:**

- [ ] `GET /admin/helpdesk/bans`
- [ ] `POST /admin/helpdesk/bans`
- [ ] `DELETE /admin/helpdesk/bans/{id}`

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

1. A ban refuses its visitor's every door with the unknown token's 401, word for word.
2. An address ban refuses that address only; a bucket ban the whole /64.
3. A lifted or expired ban lets the visitor back on its next request.
4. A banned visitor's open connection ends at its next recheck.

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] `npm run gen:inventory` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane L6 was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(`asAdmin`, `expectPersisted`, `describeCrud`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.

---

<!-- END GENERATED BUNDLES -->

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-30.1 — OpenAPI breaking-change gate.** Diff the generated spec against `main` in CI and fail on a breaking change unless the MR carries `breaking-change`. Directly protects M31's generated client. · target M31 · effort S
- **IDEA-30.2 — Test-impact selection from the dependency graph.** Use `endpoints.graph.yaml` to run only the endpoint tests affected by a diff, keeping the local loop fast once the suite doubles. · target M30 close-out or later · effort M
- **IDEA-30.3 — Response snapshot/contract tests.** Freeze each endpoint's response _shape_ (not values) so an accidental field rename is caught before the admin panel breaks. · target M30 phase 3 · effort M
- **IDEA-30.4 — Continuous perf regression tracking.** Keep the perf records in a time series and fail a scheduled job when p95 regresses >20% versus the previous run. · target post-M31 · effort M
- **IDEA-30.5 — Generated API collection.** Emit a Bruno/Postman collection from the spec + manifest so the owner can poke endpoints by hand with real actors. · target M31 · effort S
- **IDEA-30.6 — Rate-limit policy audit.** The sweep will reveal which endpoints have no limit at all; review the policy as a whole rather than per endpoint. · target M30 phase 2 · effort S
- **IDEA-30.7 — Mutation testing on the pure engines.** Prove the tests actually detect defects in the tax, coupon, spec-validation and template engines. · target backlog · effort M
- **IDEA-30.8 — `dummy` as a demo-data command for white-label instances.** The same factories could stand up a convincing demo instance for a sales demo — a product feature, not just a test tool. · target M32+ · effort S
- **IDEA-30.9 — Cheaper per-test database reset.** T30.1's measurements show the suite's real ceiling is not CPU: summed test time roughly doubles under parallelism (509s → 1108s) because `resetDatabase()` runs `TRUNCATE` over ~100 tables in `beforeEach` across hundreds of files, all against one Postgres instance. Options: truncate only the tables a test actually dirtied (tracked via `pg_stat_xact_user_tables`), wrap each test in a transaction and roll it back, or restore from the per-worker template. Any of them changes what every integration test may assume about isolation, so it is its own piece of work — and it plausibly beats every worker count measured. · target M30 close-out or later · effort L

## Risks & open questions

1. ~~**Random-data dependency.**~~ **RESOLVED (owner, 2026-08-20): `@faker-js/faker`**, a
   devDependency, exact-pinned, always seeded. The reasoning the owner gave: it supplies real `fa` and
   `en` data, and there is no value in rebuilding that wheel. T30.4 therefore carries `new-dependency`,
   the version is pinned exactly (no `^`) so output stays reproducible across installs, and the factory
   layer never reaches `dist` (the build includes only `src/**`).
2. **Reference machine for perf.** Numbers are only comparable on identical hardware. Recommendation:
   the owner's dev box is the reference for the milestone; CI perf runs are trend-only, never a gate.
3. ~~**Lane count.**~~ **RESOLVED — measured, then fixed** — see § _Parallel execution policy_ rule 9.
   A second worktree's suite could not start at all while a first one ran: `global-setup`'s
   drop-and-reclone forces a synchronous Postgres checkpoint, and 93% of the observed 431-second
   checkpoint was `fsync`. Turning durability off on the dev/test Postgres removed the constraint
   entirely; two suites now run concurrently at a 32% throughput gain. **Lane count is 2.** Distinct
   from IDEA-30.9 (#30), which is the per-_test_ `TRUNCATE` cost rather than the per-_run_ checkpoint
   cost — that one is still open and is the next ceiling.
4. **The initial conformance failure list may be large.** That is the finding, not a problem — but it
   could add unplanned bug-fix work in Phase 0. Triage with the owner before committing to fixes.
5. **The `green` tick is derived from test-file existence**, because the suite's greenness is a
   repo-level invariant enforced by the gate, not a per-row fact. Recorded as a decision so the matrix is
   not read as claiming more than it knows.
6. **Perf in CI.** Recommendation: manual/scheduled only. A perf job in the blocking pipeline would make
   every merge request slow and flaky on shared runners.
7. **~360 endpoints × ~9 scenarios ≈ 3,000+ new tests.** Even at 45% of the current per-test cost, the
   suite grows substantially. Exit criterion 9 (≤8 minutes) is the guardrail; if it cannot be met,
   IDEA-30.2 (test-impact selection) is promoted into scope rather than dropping coverage.
