/**
 * This is a separate, long-running process from the Fastify API server —
 * that's intentional (see the architecture discussion: BullMQ workers need
 * a persistent process, not a request/response-shaped one). In dev, run it
 * alongside `npm run dev` with `npm run worker`. In production, it's a
 * separate deployment target that starts `node dist/worker.js`.
 *
 * What it runs is the modules' (M70 T70.5): `startWorker` in
 * `src/worker/start.ts`. This file is only the process around it.
 */
import "dotenv/config";
import { pathToFileURL } from "node:url";
import { requireEnv } from "./config/load-env.js";
import { assertSmsTestNumbersAllowed } from "./config/sms-test-numbers.js";
import { limitDatabaseSessions } from "./database/prisma.js";
import { sessionLimitsOf } from "./database/session-limits.js";
import { logger } from "./lib/logger.js";
import { shutdownGraceSeconds, stopOnSignals } from "./lib/shutdown.js";
import { startWorker } from "./worker/start.js";
import { startHeartbeat } from "./worker/heartbeat.js";
import { createRedisConnection } from "./lib/queue/connection.js";

export async function main(): Promise<void> {
  // Fail fast: verify every env var this process actually depends on exists
  // before starting any worker, instead of discovering a missing one only
  // when the first job that happens to need it runs — same philosophy as
  // the Fastify env plugin, applied to this separate process.
  requireEnv("DATABASE_URL");
  requireEnv("REDIS_URL");
  // The delivery worker decrypts channel secrets (secret-box) — fail fast if the
  // key is absent rather than at the first send.
  requireEnv("ENCRYPTION_KEY");
  // As the API refuses it: test phone numbers are never in production.
  assertSmsTestNumbersAllowed(process.env);

  // Before the first query, as the API does, with the worker's own limit on a
  // statement: none, unless the environment says so (#292).
  await limitDatabaseSessions(sessionLimitsOf("worker"));

  const worker = await startWorker();

  // The liveness signal the container's healthcheck reads (B6): written only
  // while the event loop runs and Redis answers.
  const redis = createRedisConnection();
  redis.on("error", () => undefined); // a failed beat is logged by the heartbeat
  const heartbeat = startHeartbeat({
    ping: () => redis.ping(),
    onFailure: (error) => logger.warn({ err: error }, "the worker heartbeat did not get through"),
  });

  // A running job is given the grace period to finish (M81 T81.4). One that
  // does not is left: the queue finds it stalled and gives it to a worker that
  // is up, which is what would have happened ten seconds later anyway, when
  // the platform killed a process still waiting on it.
  stopOnSignals({
    graceSeconds: shutdownGraceSeconds(),
    close: async () => {
      heartbeat.stop();
      await worker.close();
      redis.disconnect();
    },
    exit: (code) => process.exit(code),
    log: { info: (message) => logger.info(message), error: (message) => logger.error(message) },
  });
}

// Only as the process's entrypoint, never on import (T70.5 AC5): a test, or a
// script that wants `main`, must be able to load this without starting workers.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error: unknown) => {
    logger.fatal({ err: error }, "the worker did not start");
    process.exit(1);
  });
}
