import { decryptSecret } from "../../lib/crypto/secret-box.js";
import {
  onStorageWindowUsed,
  setStorageCopyRemover,
  setStorageWriteJournal,
  setStorageRuntime,
  type PanelLocation,
  type StorageWindowEvent,
} from "../../lib/storage/s3-storage.js";
import { notify } from "../notifications/notify.js";
import { findStorageConfig } from "../../repositories/storage/storage-config.repository.js";
import { findStorageLocationsWithSecrets } from "../../repositories/storage/storage-location.repository.js";
import { journalWrite } from "../../repositories/storage/storage-write.repository.js";
import { removeLeftCopies } from "./left-copies.service.js";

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
  const [config, locations] = await Promise.all([
    findStorageConfig(),
    findStorageLocationsWithSecrets(),
  ]);
  setStorageRuntime({
    activeLocation: config?.activeLocation ?? null,
    privateLocation: config?.privateLocation ?? null,
    fallbackLocation: config?.fallbackLocation ?? null,
    mirrorLocation: config?.mirrorLocation ?? null,
    formerMirrors: config?.formerMirrors ?? [],
    panelLocations: new Map(locations.map((row) => [row.name, toPanelLocation(row)])),
  });
}

/**
 * A stored row as the driver layer takes it.
 *
 * A credential that cannot be opened THROWS, and so fails the whole load: the
 * process keeps its last view, or refuses to boot. Leaving the location out
 * instead would let a name the environment also configures (`s3`) answer from
 * the environment's bucket, which is a different store: objects would be
 * written to, and looked for in, a place their rows do not name.
 */
export function toPanelLocation(row: {
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  publicBaseUrl: string;
  uploadUrl: string | null;
  isPublicBucket: boolean;
  credentialsSealed: string;
  revision: number;
}): PanelLocation {
  const credentials = JSON.parse(decryptSecret(row.credentialsSealed)) as {
    accessKeyId: string;
    secretAccessKey: string;
  };
  return {
    name: row.name,
    isPublicBucket: row.isPublicBucket,
    revision: String(row.revision),
    config: {
      endpoint: row.endpoint,
      region: row.region,
      bucket: row.bucket,
      forcePathStyle: row.forcePathStyle,
      publicBaseUrl: row.publicBaseUrl,
      ...(row.uploadUrl ? { uploadUrl: row.uploadUrl } : {}),
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    },
  };
}

/**
 * Load now, then keep reloading until the returned function is called.
 *
 * A failed reload keeps the last view and logs: a database blip must not make
 * a process forget where new objects go.
 */
/**
 * Tell the operators when the fallback answered a read or the mirror refused a
 * write (#158 B): at most once an hour per location and kind, through the
 * notification outbox's de-duplication. Best effort: an alert that cannot be
 * queued never fails the read or the write that caused it.
 */
export function alertOnWindowUse(event: StorageWindowEvent, now = new Date()): Promise<void> {
  const hour = now.toISOString().slice(0, 13);
  const dedupeKey = `storage-window-${event.kind}-${event.location}-${hour}`;
  // The outbox de-duplicates across processes; this keeps a busy window from
  // asking it on every read in this one.
  if (alertedThisHour.has(dedupeKey)) return Promise.resolve();
  if (alertedThisHour.size >= 1000) alertedThisHour.clear();
  alertedThisHour.add(dedupeKey);
  // Queued for nobody yet: the next use of the window this hour tries again (#356).
  const notQueued = () => void alertedThisHour.delete(dedupeKey);
  return notify(
    "admin.storage_window_alert",
    { kind: event.kind, location: event.location, other: event.other, key: event.key },
    { dedupeKey },
  ).then(() => undefined, notQueued);
}

const alertedThisHour = new Set<string>();

/** Forget which alerts this process already sent (tests). */
export function resetWindowAlertsForTests(): void {
  alertedThisHour.clear();
}

export async function startStorageRuntime(log: {
  warn(object: object, message: string): void;
}): Promise<() => void> {
  onStorageWindowUsed((event) => void alertOnWindowUse(event));
  // Every write is journaled before its bytes move (#178), so no deleter takes an object
  // a writer is about to name.
  setStorageWriteJournal(journalWrite);
  // A file deleted after a migration moved it is deleted where it came from too (#339).
  setStorageCopyRemover(removeLeftCopies);
  await loadStorageRuntime();
  const timer = setInterval(() => {
    loadStorageRuntime().catch((err: unknown) => {
      log.warn({ err }, "the stored storage configuration could not be reloaded; keeping the last");
    });
  }, STORAGE_RUNTIME_REFRESH_MS);
  timer.unref();
  return () => clearInterval(timer);
}
