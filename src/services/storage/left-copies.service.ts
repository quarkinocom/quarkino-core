import {
  isLocationConfigured,
  rawStorageFor,
  storageRuntime,
} from "../../lib/storage/s3-storage.js";
import { logger } from "../../lib/logger.js";
import {
  keyReferencedAt,
  markSourceDeleted,
  migrationsWithSourceCopy,
} from "../../repositories/storage/storage-migration.repository.js";
import {
  dropWrite,
  journalWrite,
  withWriteLock,
} from "../../repositories/storage/storage-write.repository.js";
import { LOCATION_RULE_TABLES, tablesRecordingLocation } from "./storage-backfill.service.js";

/**
 * How long a journaled write may take before its row must exist (#178). A
 * write younger than this may still be on its way to naming its object, so no
 * deleter takes that object; past it, what no row names is an orphan.
 */
export const STORAGE_WRITE_GRACE_MS = 60 * 60 * 1000;

/** Write down a removal that could not happen, for the reconciliation; a failure to is said. */
async function oweRemoval(mirror: string, key: string): Promise<void> {
  await journalWrite(mirror, key).catch((failure: unknown) => {
    logger.error(
      { err: failure, mirror, key },
      "storage: a former mirror keeps a copy of a deleted object, and nothing records it",
    );
  });
}

/**
 * Remove the copy a location kept from when it was the mirror (#346).
 *
 * No row and no manifest says which files it holds, so every delete asks it; a
 * store takes the delete of a key it does not have. Kept while a row there names
 * the key, or a write there is still in flight. When the location cannot be
 * reached the key goes in the write journal, where the hourly reconciliation
 * finds an object no row names and removes it.
 */
async function removeMirrorCopy(tables: string[], mirror: string, key: string): Promise<void> {
  try {
    await withWriteLock(mirror, key, async (entry) => {
      if (entry && Date.now() - entry.createdAt.getTime() < STORAGE_WRITE_GRACE_MS) return;
      if (await keyReferencedAt(tables, mirror, key)) return;
      await rawStorageFor(mirror).delete(key);
      await dropWrite(mirror, key);
    });
  } catch (err) {
    logger.warn(
      { err, mirror, key },
      "storage: a former mirror's copy of a deleted object could not be removed yet",
    );
    await oweRemoval(mirror, key);
  }
}

/**
 * Remove the copies a migration left of an object that has just been deleted at
 * its location (#339).
 *
 * A migration copies a file and leaves the original where it was, until an
 * operator clears the source, which may be never. The row names the target, so
 * deleting the file deleted the target's object and nobody knew of the other
 * one: a person's erased passport stayed in the old bucket. The migration's
 * manifest does know, so every delete asks it.
 *
 * The source's copy is decided as the source clearing decides it: under the
 * key's write lock, kept while a row at the source names it (the same bytes
 * uploaded there again), and kept while a write there is still in flight, which
 * the hourly reconciliation settles once it is old enough.
 *
 * A source that cannot be reached does not fail the delete, as a mirror does
 * not: the manifest keeps the key, and the source clearing takes it.
 */
export async function removeLeftCopies(location: string, key: string): Promise<void> {
  const { formerMirrors, mirrorLocation } = storageRuntime();
  const former = formerMirrors.filter((mirror) => mirror !== location && mirror !== mirrorLocation);
  const mirrors = former.filter(isLocationConfigured);
  // Nothing opens the store of a former mirror whose configuration is gone, but
  // its copy is still there: the delete is owed, and written down. The hourly
  // reconciliation keeps it until the location is configured again.
  for (const mirror of former) {
    if (!isLocationConfigured(mirror)) await oweRemoval(mirror, key);
  }
  const copies = await migrationsWithSourceCopy(key);
  if (copies.length === 0 && mirrors.length === 0) return;
  const tables = (await tablesRecordingLocation()).filter((t) => !LOCATION_RULE_TABLES.has(t));
  for (const mirror of mirrors) await removeMirrorCopy(tables, mirror, key);
  for (const { id, source } of copies) {
    // Deleted there by the caller already, unless it moved back: then its row names it.
    if (source !== location && !isLocationConfigured(source)) continue;
    try {
      await withWriteLock(source, key, async (entry) => {
        if (source !== location) {
          if (entry && Date.now() - entry.createdAt.getTime() < STORAGE_WRITE_GRACE_MS) return;
          if (await keyReferencedAt(tables, source, key)) return;
          await rawStorageFor(source).delete(key);
          await dropWrite(source, key);
        }
        await markSourceDeleted(id, key);
      });
    } catch (err) {
      logger.warn(
        { err, migrationId: id, source, key },
        "storage: a migration's source copy of a deleted object could not be removed",
      );
    }
  }
}
