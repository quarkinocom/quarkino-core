#!/usr/bin/env node
import { closeOpenConnections } from "./lib/open-connections.js";

/**
 * The `quarkino` command (M74 T74.6): `node dist/cli.js <command>` in the
 * image, `npx tsx src/cli.ts <command>` in a checkout. `src/cli/run.ts` has
 * the commands and the exit codes.
 *
 * stdout is the command's answer, and nothing else writes to it: the log goes
 * to stderr (`src/lib/logger.ts`). That is decided when the logger is built,
 * so it is set here before anything that could build it is loaded.
 */
process.env.QUARKINO_LOG_TO = "stderr";
const { dropRoot } = await import("./cli/run-as.js");
dropRoot(process.argv.slice(2), process.env);
const { runCli } = await import("./cli/run.js");

process.exitCode = await runCli(process.argv.slice(2), {
  streams: {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  },
  env: process.env,
  cwd: process.cwd(),
  envFile: true,
});

// What the command opened on the way (the database's pool, a Redis connection
// a cache or a queue made) is closed, so the process ends when the command
// does. Anything still open after that is a leak: it is named, and the shell,
// or the deploy, is not kept waiting on it.
await closeOpenConnections();
setTimeout(() => {
  process.stderr.write("quarkino: something the command opened is still open; exiting anyway.\n");
  process.exit();
}, 5_000).unref();
