import { setStorageRuntime } from "../../lib/storage/s3-storage.js";
import { findStorageConfig } from "../../repositories/storage/storage-config.repository.js";

/**
 * Keep this process's view of the stored storage configuration current (#158).
 *
 * The accessors in `lib/storage/s3-storage.ts` are synchronous and cannot read
 * the database, so each process loads the stored state at boot and again on a
 * short timer. A timer rather than a publish-subscribe channel, because a stale
 * view is SAFE here: every row records the location it was written to, so a
 * process that wrote one more object to the previous active location wrote a
 * row that says so, and that object is read back from where it is.
 */

/** How often a process re-reads the stored state. Short enough for an operator, cheap enough to ignore. */
export const STORAGE_RUNTIME_REFRESH_MS = 15_000;

/** Load the stored state into this process. Absent state leaves the environment's answer standing. */
export async function loadStorageRuntime(): Promise<void> {
  const config = await findStorageConfig();
  setStorageRuntime({
    activeLocation: config?.activeLocation ?? null,
    privateLocation: config?.privateLocation ?? null,
  });
}

/**
 * Load now, then keep reloading until the returned function is called.
 *
 * A failed reload keeps the last view and logs: a database blip must not make
 * a process forget where new objects go.
 */
export async function startStorageRuntime(log: {
  warn(object: object, message: string): void;
}): Promise<() => void> {
  await loadStorageRuntime();
  const timer = setInterval(() => {
    loadStorageRuntime().catch((err: unknown) => {
      log.warn({ err }, "the stored storage configuration could not be reloaded; keeping the last");
    });
  }, STORAGE_RUNTIME_REFRESH_MS);
  timer.unref();
  return () => clearInterval(timer);
}
