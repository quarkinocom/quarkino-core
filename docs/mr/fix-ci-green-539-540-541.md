## Summary

The pipeline on `main` (`0a3ab92`) is red, and it turns out for three unrelated reasons rather
than one. This branch fixes all three: a Redis connection leak that bypassed the entire per-worker
test isolation, an environment gap that made the two artifact-generator steps fail the moment the
suite went green, and a timeout that was measuring runner load rather than catching a hang.

From: a job that cannot pass, plus a leak that succeeds silently on every developer machine.
To: `367 files / 2760 tests` green, both generator checks passing with `.env` hidden, and zero
stray sockets during a full gate.

## Scope

Three commits, one per issue. Closes #539, closes #540, closes #541.

## Key changes

### BUG-TESTING-01 — the queue connection leak (#539)

Three suites were opening eight Redis connections each to a hardcoded `127.0.0.1:6379`.

BullMQ decides what it was handed by duck-typing: `isRedisInstance` wants `connect`, `disconnect`
and `duplicate`, and anything else is taken for connection **options** and merged over its own
default of `{ host: "127.0.0.1", port: 6379 }`. A test double implementing only the commands
`src/lib/cache/*` calls therefore produced a real client that never reads `REDIS_URL` — and since
a refused connection is retried rather than thrown, it said nothing.

|                         | Before                                    | After                                                      |
| ----------------------- | ----------------------------------------- | ---------------------------------------------------------- |
| `queues.ts` at import   | eight `new Queue(...)`, eight connections | nothing; built on first use                                |
| A non-client connection | silently reinterpreted as options         | refused by name, pointing at `test/helpers/queue-mocks.ts` |
| Queue export surface    | the real `Queue`                          | unchanged — the proxy forwards all of it                   |

Both halves are needed. Laziness is what actually silences the three suites (none of them
enqueue). The check is what stops the next double from being reinterpreted.

The proxy forwards the whole `Queue` API rather than the two methods the application happens to
call: `notify-real-queue.test.ts` — the file that mocks nothing on purpose, guarding
BUG-NOTIFY-01 — reaches for `obliterate()` and `getJob()`. Inspection (`then`, symbol keys) is
excluded so `console.log`, an accidental `await`, or the runner's diff printer cannot build a
queue.

### BUG-CI-01 — no app secrets for the generators (#540)

`.gitlab-ci.yml` stated that the test job is hermetic. That was true of Vitest and not of the job:
`test.env` reaches Vitest workers and nothing else, while both generators boot the same app under
`tsx`. Locally they work because a developer has a `.env`; CI has none.

The five variables the env schema requires with no default now live in one module
(`test/setup/hermetic-env.ts`) that `vitest.config.ts` and both generators read, instead of being
written down twice and left to drift. `dotenv/config` runs first in each generator and the fill is
missing-only, so a developer's real configuration always wins.

### BUG-TESTING-02 — timeouts sized from measurement (#541)

`testTimeout` 5s → 15s, `hookTimeout` 10s → 60s, with the measurement recorded in the config so
the numbers are not mistaken for guesses.

## Testing & verification

- `npm run lint` · `npm run typecheck` · `npm run format:check` — green
- `npm test` — **367 files / 2760 tests passed** (was 366 / 2756; +1 file, +4 tests)
- `npm run build` — green
- `npm run gen:inventory:check` — 412 endpoints up to date
- `npm run gen:bundles:check` — 58 bundles, 412 endpoints up to date
- Both generator checks re-run with `.env` hidden and only `DATABASE_URL`/`REDIS_URL` supplied,
  reproducing the CI environment — both green
- `ss -tn` polled throughout a full gate: **zero** sockets to `127.0.0.1:6379` (was 24 — eight per
  affected file)
- The new `test/unit/queue-lazy.test.ts` fails four ways against the previous `queues.ts`, the
  first being `expected 8 to be +0`

## Behavior / compatibility

No application behaviour changes. Every queue export keeps its name and its full `Queue` API; the
only difference is when the connection is opened. The ~50 test files that mock
`src/lib/queue/queues.js` are unaffected, and none of the three previously-leaking test files
needed editing — laziness alone silenced them.

## Migrations & ops

None. No schema change, no new environment variable, no CI variable added — the generators supply
their own placeholders.

## Security 🔒

This is the security-relevant part of the branch, and it is a fix rather than a risk.

The leaking path never consulted `REDIS_URL`, so it landed outside every boundary the harness
builds — not the worker's logical DB, and not the project's own instance on 6385.
`per-worker-env.ts` rewrites Redis unconditionally for a reason recorded in its own comment: a
`npm run worker` sharing a keyspace can claim a job a test enqueued and deliver it for real. The
harness self-test could not catch this because it asserts on `process.env`, and this path does not
read `process.env`.

Observed impact: on the dev box, port 6379 is answered by an **unrelated application's** Redis,
which now holds eight `bull:*:meta` keys this project put there. Those keys are another service's
data to remove, so they are left for the owner rather than deleted here.

No credentials, tokens or user data were involved. The values added in `test/setup/hermetic-env.ts`
are placeholders, not secrets — nothing signs, encrypts or authenticates with them.

## Reviewer guide

Start with `src/lib/queue/queues.ts` — `assertRedisClient()` and `defineQueue()` are the whole
change, and the comments carry the evidence. Then `test/unit/queue-lazy.test.ts`, which asserts
both halves and pins the premise by calling BullMQ's own `isRedisInstance` on the stand-in.
`test/setup/hermetic-env.ts` and the two three-line edits in `scripts/gen-*.ts` are the CI fix.

## Refs

- #539 BUG-TESTING-01 · #540 BUG-CI-01 · #541 BUG-TESTING-02
- Failing jobs: 17963 (hook timeout on `main`), 17950 (generators, all tests green)
