import { activeLocation, privateLocation, rawStorageFor } from "../../lib/storage/s3-storage.js";

/**
 * Can this process store and fetch objects? For `/health/ready` (#158, decision G).
 *
 * ## Cheap by construction
 *
 * A readiness probe is polled every few seconds by every orchestrator and
 * uptime checker pointed at the instance. Asking object storage on each poll
 * would turn monitoring into a steady stream of billed requests — and, against
 * a slow bucket, into the request pile-up #760 describes. So the answer is
 * CACHED for {@link STORAGE_PROBE_TTL_MS}, refreshed at most once per window,
 * and a poll that finds the answer stale starts the refresh and returns the
 * previous answer rather than waiting for it. Only the very first poll waits,
 * bounded like every other probe.
 *
 * ## What is asked
 *
 * A HEAD of one small canary object. If it is absent the canary is written,
 * once: an S3 bucket the credentials may not list answers a HEAD of a missing
 * key with 403 rather than 404, which would read as an outage when it is not,
 * and a write proves the thing that matters — that uploads can land.
 *
 * ## It does not decide readiness
 *
 * `ok` stays Postgres and Redis. An API whose bucket is down still answers
 * every request that does not touch a file, and an orchestrator that pulled it
 * out of rotation for a bucket outage would turn a partial failure into a
 * total one. The field is there for the operator and the panel to see.
 */

export const STORAGE_PROBE_TTL_MS = 60_000;
export const STORAGE_CANARY_KEY = "health/canary.txt";

interface Cached {
  ok: boolean;
  at: number;
}

let cached: Cached | null = null;
let inFlight: Promise<boolean> | null = null;

export async function probeLocation(location: string): Promise<boolean> {
  // The store itself, not its window: a probe that the fallback answered would say nothing.
  const storage = rawStorageFor(location);
  try {
    if ((await storage.headObject(STORAGE_CANARY_KEY)) !== null) return true;
  } catch {
    // Fall through to the write: see the file comment on 403 for a missing key.
  }
  await storage.put({
    key: STORAGE_CANARY_KEY,
    body: Buffer.from("quarkino storage canary\n", "utf8"),
    contentType: "text/plain",
    cacheControl: "no-store",
  });
  return (await storage.headObject(STORAGE_CANARY_KEY)) !== null;
}

/** Ask now, every location new objects go to; never throws. */
export async function probeStorageNow(): Promise<boolean> {
  const locations = [...new Set([activeLocation(), privateLocation()])];
  try {
    const answers = await Promise.all(locations.map((location) => probeLocation(location)));
    return answers.every(Boolean);
  } catch {
    return false;
  }
}

function refresh(now: number): Promise<boolean> {
  inFlight ??= probeStorageNow()
    .then((ok) => {
      cached = { ok, at: now };
      return ok;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * The cached answer, refreshed when stale. The first call waits for a probe
 * (the caller bounds it); later calls never wait.
 */
export async function checkStorage(now: number = Date.now()): Promise<boolean> {
  if (!cached) return refresh(now);
  if (now - cached.at >= STORAGE_PROBE_TTL_MS) void refresh(now);
  return cached.ok;
}

/** The last answer without asking, for the status read; null before the first probe. */
export function lastStorageProbe(): { ok: boolean; at: Date } | null {
  return cached ? { ok: cached.ok, at: new Date(cached.at) } : null;
}

/** Forget the cached answer. For tests. */
export function resetStorageProbe(): void {
  cached = null;
  inFlight = null;
}
