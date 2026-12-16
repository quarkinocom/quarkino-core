import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withTimeout } from "../utils/with-timeout.js";

/**
 * The worker's liveness signal (B6).
 *
 * The worker serves no HTTP, so the image's `/health` probe cannot say whether
 * it is alive. A process that is up but hung (a blocked event loop) or cut off
 * from Redis (so it takes no job) looks exactly like a healthy one to the
 * platform. So the process writes the time to a file, and only after Redis has
 * answered a PING within `PING_TIMEOUT_MS`:
 *
 * - a blocked event loop never runs the timer, so the file goes stale;
 * - a lost Redis connection makes the PING fail or time out, so the file goes
 *   stale as well.
 *
 * `node dist/worker/health.js` (the container's `healthcheck`) reads the file
 * and fails when it is older than `HEARTBEAT_MAX_AGE_MS`.
 */

export const HEARTBEAT_INTERVAL_MS = 15_000;
/** Four missed beats. The container healthcheck runs every 30 seconds. */
export const HEARTBEAT_MAX_AGE_MS = 60_000;
export const PING_TIMEOUT_MS = 5_000;

/** Where the beat is written: the same path in the worker and in its health check. */
export function heartbeatFile(): string {
  return join(tmpdir(), "quarkino-worker-heartbeat");
}

export interface HeartbeatOptions {
  /** Resolves when Redis answers; rejects or never resolves when it does not. */
  ping: () => Promise<unknown>;
  file?: string;
  intervalMs?: number;
  pingTimeoutMs?: number;
  now?: () => number;
  /** Told once per failed beat. */
  onFailure?: (error: unknown) => void;
}

export interface Heartbeat {
  /** One beat, now. Resolves true when the file was written. */
  beat(): Promise<boolean>;
  stop(): void;
}

export function startHeartbeat(options: HeartbeatOptions): Heartbeat {
  const file = options.file ?? heartbeatFile();
  const now = options.now ?? Date.now;
  const pingTimeoutMs = options.pingTimeoutMs ?? PING_TIMEOUT_MS;
  const beat = async (): Promise<boolean> => {
    try {
      await withTimeout(options.ping(), pingTimeoutMs);
      writeFileSync(file, String(now()));
      return true;
    } catch (error) {
      options.onFailure?.(error);
      return false;
    }
  };
  void beat();
  const timer = setInterval(() => void beat(), options.intervalMs ?? HEARTBEAT_INTERVAL_MS);
  return { beat, stop: () => clearInterval(timer) };
}
