/**
 * Fastify has its own built-in pino instance (configured in src/app.ts).
 * This is the equivalent for anything running outside a Fastify request
 * lifecycle: the queue worker process, and the `quarkino` command.
 *
 * The command's stdout is its answer, one document under `--json`, so its log
 * goes to stderr: `src/cli.ts` sets `QUARKINO_LOG_TO=stderr` before a command
 * loads this module. A log line on that stdout is a document nobody can parse
 * (M74 T74.10, found by the rollback job's sabotage).
 */
import pino from "pino";
import { LOG_REDACT_CENSOR, LOG_REDACT_PATHS } from "../config/log-redact.js";

const fd = process.env.QUARKINO_LOG_TO === "stderr" ? 2 : 1;
const pretty = process.env.NODE_ENV !== "production";

export const logger = pino(
  {
    level: process.env.LOG_LEVEL ?? "info",
    redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACT_CENSOR },
    transport: pretty
      ? {
          target: "pino-pretty",
          options: { translateTime: "HH:MM:ss", ignore: "pid,hostname", destination: fd },
        }
      : undefined,
  },
  pretty ? undefined : pino.destination(fd),
);
