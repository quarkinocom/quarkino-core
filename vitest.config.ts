import "dotenv/config";
import { defineConfig } from "vitest/config";
import { placeholderSecrets, scrubInstallTimeVariables } from "./test/setup/hermetic-env.js";
import { isSharded, resolveWorkerCount } from "./test/setup/workers.js";
import { TimeoutMarginReporter } from "./test/setup/timeout-margin-reporter.js";

/**
 * Integration tests run against a SEPARATE physical database
 * (`..._test`) so they can freely truncate tables between tests without
 * ever touching dev data. The URL is derived from the dev DATABASE_URL by
 * swapping the database name, and exported to the global-setup process via
 * `process.env` (Vitest's `test.env` below only reaches the worker
 * processes, not the global-setup that provisions the schema).
 *
 * Since M30 T30.1 the suite can also SHARD: with `TEST_WORKERS > 1` each fork
 * gets its own clone of that database plus its own Redis logical DB (see
 * `test/setup/{workers,per-worker-env,global-setup}.ts`), which is what lets
 * files run in parallel. `TEST_WORKERS=1` restores the original single-database,
 * one-file-at-a-time behaviour — the escape hatch for reproducing a failure.
 *
 * `dotenv/config` is imported first (M30 T30.7). Without it, `DATABASE_URL` and
 * `TEST_DATABASE_URL` from a checkout's `.env` are invisible here — this file
 * runs before the app's module graph, so nothing has loaded `.env` yet — and the
 * hardcoded fallback below wins. That is not a theoretical concern: it made
 * three isolated worktrees all run against the MAIN checkout's test database,
 * which looked like isolation right up until two of them truncated each other.
 */
const DEV_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5435/quarkino_core";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? DEV_DATABASE_URL.replace(/\/[^/]+$/, "/quarkino_core_test");

// Make the resolved test URL visible to the global-setup process.
process.env.TEST_DATABASE_URL = TEST_DATABASE_URL;

// What an installation IS never comes from a developer's `.env` into the suite
// (M70 T70.3): removed here, before any worker is forked, so none inherits it.
scrubInstallTimeVariables();

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    globalSetup: ["./test/setup/global-setup.ts"],
    // Runs inside each worker BEFORE the test file's imports, so the app's
    // Prisma and Redis singletons are constructed against this worker's own
    // database and keyspace. No-op when the suite isn't sharded.
    setupFiles: [
      "./test/setup/per-worker-env.ts",
      // Records which worker ran which file, and when (#761). Second in the
      // list because it reads the URLs the first one rewrites.
      "./test/setup/attribution-hooks.ts",
      // Fails the test that provoked a 2xx its own schema cannot serialise
      // (#1042). Last, because it is the only one that can fail a build.
      "./test/setup/response-shape-hooks.ts",
    ],
    /**
     * Clear every mock's recorded calls before each test (#682).
     *
     * A test file that mocks a queue at MODULE scope has a class of assertion
     * that cannot fail: "nothing was queued" reads whatever the previous case
     * in the file enqueued. It was confirmed in
     * `admin-notification-templates.test.ts` on 2026-09-02 — every negative
     * queue assertion in that file had been reading the previous case's send.
     *
     * What makes it hide so well is ADJACENT, CORRECT cleanup of something
     * else: `resetDatabase()` runs in the same `beforeEach`, a reader sees
     * per-case teardown and stops asking. The database is reset; a mock array
     * living outside the database is not.
     *
     * So the reset belongs HERE rather than in each file. Per-file discipline
     * is precisely what already failed, and a file cannot opt out of this one
     * by omission — which is the property that matters, since the file that
     * forgets is the file with the defect.
     *
     * `clearMocks`, not `mockReset`: this empties `mock.calls` and leaves
     * implementations alone, so a `mockResolvedValue` set at module scope or in
     * a `beforeAll` still stands. Resetting implementations would break files
     * that configure a double once for the whole run.
     */
    clearMocks: true,
    // The default output, and the cases near their timeout at its end (#1305,
    // `test/setup/timeout-margin-reporter.ts`). A `--reporter` on the command
    // line replaces both.
    reporters: ["default", new TimeoutMarginReporter()],
    // Files may only run in parallel when each worker owns its own database —
    // otherwise they would truncate each other's tables mid-test.
    fileParallelism: isSharded(),
    pool: "forks",
    // Vitest 4 removed `test.poolOptions`; the worker count is top-level now.
    // This is load-bearing rather than a tuning knob: `global-setup.ts`
    // provisions exactly `resolveWorkerCount()` databases and Redis indices, and
    // `per-worker-env.ts` maps `VITEST_POOL_ID` onto them. If the runner were
    // free to spawn more workers than that, a worker would land on a slot that
    // was never provisioned.
    maxWorkers: resolveWorkerCount(),
    // `gc()`, for the measurements that force a collection either side of
    // what they measure (`upload-memory.test.ts`). Without it `globalThis.gc`
    // is undefined, the call is skipped, and a heap delta depends on when V8
    // happens to collect: a reset that left a little more garbage behind
    // turned M60's AC 4 red with a 56 MB "difference" that was one collection
    // landing inside the first of two runs (M71 T71.11). Exposing it costs
    // nothing until something calls it.
    execArgv: ["--expose-gc"],
    /**
     * A timeout is here to catch a hang, not to measure how loaded the runner
     * was (BUG-TESTING-02). Vitest's defaults — 5s per test, 10s per hook — were
     * set against a dev box, and CI runs about five times slower: job 17963 took
     * 926s where the same suite takes ~180s locally, across four workers on a
     * shared runner.
     *
     * Measured against those defaults, the margins were thin rather than
     * comfortable. `reference.test.ts` does `buildApp()` + `ready()` +
     * `resetDatabase()` + `seedReference()` (~250 countries and their
     * subdivisions) in one `beforeAll`: 3.7s locally, so ~19s under CI load
     * against a 10s ceiling. It failed on job 17963 and passed on 17950, at the
     * same commit. The slowest single assertion observed in CI is 3.2s against
     * the 5s default — the same shape of problem, one load spike away.
     *
     * These are an order of magnitude above the measured worst case, which
     * still catches a hang (unbounded by definition) without ever failing on
     * load.
     *
     * The runner has since caught up with the margin (#1305): every run ends
     * with the cases that used 60% or more of their own timeout, this one or
     * the one a case sets itself, and writes them to `TEST_TIMEOUT_REPORT`
     * (in CI, the test job's `timeout-margin-report.json` artifact). A case on
     * that list is budgeted before a load spike fails a pipeline with it,
     * which is also why this number is not raised to buy margin for a few.
     */
    testTimeout: 15_000,
    hookTimeout: 60_000,
    // Hermetic, non-secret config so tests never depend on the real .env.
    env: {
      NODE_ENV: "test",
      // Arms the 2xx-shape probe in `src/plugins/responseShapeProbe.plugin.ts`
      // (#1042). Set here and nowhere else — a production instance pays one
      // string comparison at boot and nothing per request.
      RESPONSE_SHAPE_PROBE: "1",
      // Keep the suite output readable — the app logs verbosely otherwise.
      LOG_LEVEL: "silent",
      TRUST_PROXY: "false",
      DOCS_ENABLED: "true",
      DATABASE_URL: TEST_DATABASE_URL,
      // The five the env schema requires with no default, shared with the two
      // artifact generators so the values cannot drift (BUG-CI-01).
      ...placeholderSecrets,
      PUBLIC_APP_URL: "http://localhost:4000",
      PUBLIC_WEB_URL: "http://localhost:3000",
      SMTP_HOST: "smtp.test",
      SMTP_PORT: "587",
      SMTP_USER: "test-user",
      SMTP_PASS: "test-pass",
      EMAIL_FROM: "no-reply@test",
      // The shape is the suite's, never the checkout's `.env`; a suite that
      // needs real files says so (`test/helpers/local-media.ts`).
      MEDIA_STORAGE_MODE: "direct",
      // Dummy object-storage config so the storage layer builds; the AWS SDK is
      // mocked in the media tests, so nothing hits a real bucket.
      S3_ENDPOINT: "https://s3.test",
      S3_REGION: "test",
      S3_BUCKET: "test-bucket",
      S3_ACCESS_KEY_ID: "test-key",
      S3_SECRET_ACCESS_KEY: "test-secret",
      S3_PUBLIC_BASE_URL: "https://s3.test/test-bucket",
    },
  },
});
