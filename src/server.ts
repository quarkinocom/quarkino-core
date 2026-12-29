// Load .env into process.env before buildApp reads TRUST_PROXY at Fastify
// construction time (the env plugin also loads it, but that runs later).
import "dotenv/config";
import { buildApp } from "./app.js";
import { limitDatabaseSessions } from "./database/prisma.js";
import { sessionLimitsOf } from "./database/session-limits.js";
import { stopOnSignals } from "./lib/shutdown.js";

async function main() {
  // Before the first query: a statement, a wait for a lock and a transaction
  // left open each end within seconds here (#292).
  await limitDatabaseSessions(sessionLimitsOf("api"));

  // The schema is this build's before anything reads it (M74 T74.8), and the
  // stored data is held to this instance's modules before it serves (M72
  // T72.3): a workflow naming an effect no enabled module provides stops the
  // boot, instead of the first order that takes it.
  const app = await buildApp({ verifyStoredData: true, checkSchema: true });

  try {
    await app.listen({ port: app.config.PORT, host: "0.0.0.0" });
    app.log.info(`Swagger docs available at http://localhost:${app.config.PORT}/docs`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }

  // Graceful shutdown, so a request in flight is not dropped mid-response when
  // a new container replaces this one, and bounded (M81 T81.4): `close()` tells
  // every live connection to come back and waits for what is in flight, and
  // what has not ended when the grace period is over is left behind. Without
  // the bound, one socket a client would not let go of held the deploy until
  // the platform killed the process.
  stopOnSignals({
    graceSeconds: app.config.SHUTDOWN_GRACE_SECONDS,
    close: () => app.close(),
    exit: (code) => process.exit(code),
    log: { info: (message) => app.log.info(message), error: (message) => app.log.error(message) },
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
