import "dotenv/config";
import { currentWorkerSlot, isSharded, workerDatabaseUrl, workerRedisUrl } from "./workers.js";

/**
 * Per-worker resource isolation (M30 T30.1).
 *
 * Runs as a Vitest `setupFile`, which means it executes inside the worker
 * process **before** the test file — and therefore before the app's module
 * graph is imported. That ordering is the whole point: `src/database/prisma.ts`
 * reads `DATABASE_URL` and `src/lib/queue/connection.ts` reads `REDIS_URL` at
 * construction time, so rewriting them here is enough to point an entire worker
 * at its own database and its own Redis logical DB without either module
 * knowing this file exists.
 *
 * `dotenv/config` is imported first because `REDIS_URL` comes from `.env`
 * (unlike the hermetic values in `vitest.config.ts`), and it has to be present
 * before it can be rewritten.
 *
 * With `TEST_WORKERS=1` the DATABASE rewrite is a no-op and the suite uses the
 * single `_test` database exactly as it did before sharding existed. The REDIS
 * rewrite still applies — see the note on it below.
 */
const slot = currentWorkerSlot();

/**
 * Redis is rewritten **unconditionally**, not just when sharded.
 *
 * Cache busting, rate-limit counters and BullMQ all share one keyspace, so two
 * workers on one logical DB would see each other's keys — the class of bug the
 * M29 wallet flake turned out to be. That argument only needs sharding.
 *
 * The second argument does not. Most suites mock the queue module, but the ones
 * that exercise a REAL BullMQ queue must never share the development instance:
 * a `npm run worker` running alongside the suite would happily claim a job a
 * test enqueued and email a real person. With `TEST_WORKERS=1` this file used to
 * be a no-op, which left those suites pointed at the dev keyspace — logical DB 0
 * — exactly where the worker is listening. Slot 1 maps to index 1, so the app's
 * default index 0 is now never the test target in either mode.
 */
const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("REDIS_URL is not set — cannot isolate the test Redis keyspace.");
// Stash the un-rewritten URL before overwriting it: the harness self-test needs
// the base to recompute what this worker's index should have been, and after
// the rewrite there is no way back to it.
process.env.TEST_REDIS_BASE_URL = redisUrl;
process.env.REDIS_URL = workerRedisUrl(redisUrl, slot);

if (isSharded()) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set — cannot shard the test database.");
  process.env.DATABASE_URL = workerDatabaseUrl(databaseUrl, slot);

  // N workers each holding the pg default pool would exhaust Postgres'
  // `max_connections` long before N gets interesting. Each worker runs one file
  // at a time, so a small pool is plenty.
  process.env.DATABASE_POOL_MAX ??= "5";
}
