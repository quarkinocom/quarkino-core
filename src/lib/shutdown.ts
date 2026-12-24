/**
 * Stopping a process within a time it was given (M81 T81.4).
 *
 * `SIGTERM` used to run `await app.close()` and nothing else. Whatever kept
 * `close()` from returning (an open stream, a socket a client would not let go
 * of, a job that would not finish) kept the process, until the platform lost
 * patience and killed it: Docker and Swarm wait ten seconds by default
 * (`docker stop`, `stop_grace_period`), Kubernetes thirty
 * (`terminationGracePeriodSeconds`), and then send `SIGKILL`, which runs no
 * handler and flushes no log.
 *
 * So the process gives itself a deadline shorter than the platform's, and
 * keeps it: it closes, and if closing is not done when the grace period is
 * over it says what it was waiting on and exits by its own hand. Exit code 1
 * for that, so "did not drain in time" can be told from a clean stop in the
 * platform's own history of the task.
 */

import type { Server } from "node:http";
import type { Socket } from "node:net";

/** How often a closing server looks again for connections that have gone idle. */
const IDLE_SWEEP_MS = 250;

/** As much of Fastify as the sweep needs: its hooks, and Node's server. */
interface ClosingApp {
  addHook(name: "preClose" | "onClose", hook: () => Promise<void>): unknown;
  readonly server: Pick<Server, "on" | "closeIdleConnections">;
}

/**
 * While the server closes, close the connections that go idle.
 *
 * Node's `server.close()` closes the connections that are idle at that moment
 * and no other: one that was answering a request then, and finishes a moment
 * later, is a keep-alive connection again, and the server waits for its client
 * to let go of it, for as long as the keep-alive timeout (`server-timeouts.ts`).
 * T81.1 measured exactly that on an ended stream. Looking again four times a
 * second ends each such connection as it comes to rest, so `close()` returns
 * when the last request in flight has been answered, and not a minute later.
 *
 * And one kind of connection is never idle to Node at all: one that was
 * opened and has sent nothing (a browser's speculative connection, a client's
 * pool keeping one warm). It is not waiting for a response, it is never swept,
 * and measured here it held `close()` until its client gave it up. A
 * connection that has sent no byte has no request to lose, so a closing
 * server destroys it.
 *
 * Call it before any plugin is registered: its `onClose` then runs last, after
 * the server has closed.
 */
export function sweepIdleConnectionsWhileClosing(app: ClosingApp): void {
  const sockets = new Set<Socket>();
  app.server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  let sweep: NodeJS.Timeout | null = null;
  const look = () => {
    app.server.closeIdleConnections();
    for (const socket of sockets) if (socket.bytesRead === 0) socket.destroy();
  };
  app.addHook("preClose", () => {
    sweep ??= setInterval(look, IDLE_SWEEP_MS);
    // The grace period decides when the process gives up, not this.
    sweep.unref();
    return Promise.resolve();
  });
  app.addHook("onClose", () => {
    if (sweep) clearInterval(sweep);
    sweep = null;
    return Promise.resolve();
  });
}

export const SHUTDOWN_GRACE_VARIABLE = "SHUTDOWN_GRACE_SECONDS";
export const DEFAULT_SHUTDOWN_GRACE_SECONDS = 10;
const GRACE_LIMITS = { min: 1, max: 600 };

/**
 * The grace period from the environment, for a process that has no validated
 * configuration of its own (the worker). A value that is not a number in the
 * range is the default: a process must always have a deadline.
 */
export function shutdownGraceSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[SHUTDOWN_GRACE_VARIABLE];
  const value = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  if (!Number.isFinite(value) || value < GRACE_LIMITS.min || value > GRACE_LIMITS.max) {
    return DEFAULT_SHUTDOWN_GRACE_SECONDS;
  }
  return value;
}

export interface ShutdownLog {
  info(message: string): void;
  error(message: string): void;
}

export interface ShutdownOptions {
  readonly graceSeconds: number;
  /** What closing is: `app.close()`, `worker.close()`. */
  readonly close: () => Promise<unknown>;
  /** `process.exit`, except in a test. */
  readonly exit: (code: number) => void;
  readonly log: ShutdownLog;
}

/**
 * Close, and exit: 0 when closing finished, 1 when the grace period ended
 * first or closing failed. Resolves when `exit` has been called, so a test can
 * wait on it; in a process, `exit` does not return.
 */
export function shutdownWithin(options: ShutdownOptions): Promise<void> {
  const { graceSeconds, close, exit, log } = options;
  return new Promise<void>((resolve) => {
    let exited = false;
    const leave = (code: number) => {
      if (exited) return;
      exited = true;
      clearTimeout(deadline);
      exit(code);
      resolve();
    };
    // Not `unref`: this timer is the one thing that must outlive whatever is
    // holding the process open.
    const deadline = setTimeout(() => {
      log.error(
        `not closed after ${graceSeconds} s (${SHUTDOWN_GRACE_VARIABLE}): exiting with what remains`,
      );
      leave(1);
    }, graceSeconds * 1_000);
    close().then(
      () => leave(0),
      (error: unknown) => {
        log.error(`closing failed: ${error instanceof Error ? error.message : String(error)}`);
        leave(1);
      },
    );
  });
}

/**
 * Stop on `SIGINT` and `SIGTERM`, once. A second signal while the first is
 * being answered is somebody who will not wait: the process exits at once.
 */
export function stopOnSignals(
  options: ShutdownOptions,
  target: Pick<NodeJS.Process, "on"> = process,
): void {
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    target.on(signal, () => {
      if (stopping) {
        options.log.error(`received ${signal} again: exiting now`);
        options.exit(1);
        return;
      }
      stopping = true;
      options.log.info(
        `received ${signal}: closing, with ${options.graceSeconds} s to finish (${SHUTDOWN_GRACE_VARIABLE})`,
      );
      void shutdownWithin(options);
    });
  }
}
