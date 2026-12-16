import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { HEARTBEAT_MAX_AGE_MS, heartbeatFile } from "./heartbeat.js";

/**
 * The worker container's `healthcheck` (B6): `node dist/worker/health.js`.
 * Exit 0 when the worker's heartbeat is recent, 1 when it is missing, unreadable
 * or older than `maxAgeMs`. It imports nothing but the file system, so it starts
 * in a few milliseconds and never touches Redis or Postgres itself.
 */
export function workerIsHealthy(
  file: string = heartbeatFile(),
  maxAgeMs: number = HEARTBEAT_MAX_AGE_MS,
  now: number = Date.now(),
): boolean {
  try {
    const beat = Number(readFileSync(file, "utf8"));
    return Number.isFinite(beat) && now - beat <= maxAgeMs && beat - now <= maxAgeMs;
  } catch {
    return false;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exit(workerIsHealthy() ? 0 : 1);
}
