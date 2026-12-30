import { createHash } from "node:crypto";
import { PassThrough, type Readable } from "node:stream";
import type { StorageMigration } from "../../generated/prisma/client.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import {
  activeLocation,
  isLocationConfigured,
  isPublicLocation,
  locationIdentity,
  privateLocation,
  rawStorageFor,
} from "../../lib/storage/s3-storage.js";
import {
  enqueueStorageMigration,
  STORAGE_DELETE_SOURCE_JOB,
  STORAGE_MIGRATE_JOB,
} from "../../lib/queue/queues.js";
import { logger } from "../../lib/logger.js";
import { findStorageConfig } from "../../repositories/storage/storage-config.repository.js";
import {
  countObjectsByLocation,
  countPoliciesTargeting,
} from "../../repositories/storage/storage-location.repository.js";
import {
  cancelRequested,
  claimSourceDeletion,
  countRowsAt,
  createStorageMigration,
  deletableKeys,
  findPendingSourceDeletions,
  findStorageMigration,
  keyReferencedAnywhere,
  keyReferencedAt,
  lastIdAt,
  latestStorageMigration,
  listStorageMigrations,
  markSourceDeleted,
  moveRow,
  recordMigrationItem,
  repointPolicies,
  rowsAt,
  setActiveAndPrivateLocation,
  setFallbackLocation,
  setMirrorLocation,
  STORED_OBJECT_TABLES,
  transitionStorageMigration,
  updateStorageMigration,
  type SourceRow,
} from "../../repositories/storage/storage-migration.repository.js";
import {
  dropWrite,
  journaledKeysAt,
  markLeftBehind,
  unsettledWritesBefore,
  withWriteLock,
  type JournalCursor,
  type JournalEntry,
} from "../../repositories/storage/storage-write.repository.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { cursorPage, resolveCursor, type CursorRequest } from "../../utils/cursor.js";
import { recordAudit, AuditAction, AuditTargetType } from "../audit/audit.service.js";
import { STORAGE_WRITE_GRACE_MS } from "./left-copies.service.js";
import { LOCATION_RULE_TABLES, tablesRecordingLocation } from "./storage-backfill.service.js";
import { loadStorageRuntime, STORAGE_RUNTIME_REFRESH_MS } from "./storage-runtime.service.js";

/**
 * Moving every stored object from one location to another (#158 C, ADR D-010).
 *
 * ## What one row's move is
 *
 * 1. Read the row at the source: its keys (the original, every variant, every
 *    key column), whether it is private, and a digest of the whole row.
 * 2. For each key: hash the source object while copying it to the target, then
 *    read the target's copy back and hash that. Equal, or the copy is removed
 *    and the row stays. An object already at the target is kept only when its
 *    bytes are the same; a different one fails the row and is never overwritten.
 * 3. Flip the row: `UPDATE … SET storage_target = target WHERE id = … AND
 *    storage_target = source AND md5(row) = digest`. A row that changed between
 *    1 and 3 (a regenerated rendition, a new focal point, a delete) is not
 *    flipped: the copies this pass wrote for it are removed, and the next pass
 *    takes the row as it is now.
 *
 * ## Passes, and why the job is resumable
 *
 * A pass walks every table in id order. A moved row names the target, so a
 * pass that starts again (the worker restarted, the job stalled) finds only
 * what is left. Passes repeat until one moves nothing.
 *
 * ## Activation drains first
 *
 * With `activate`, once nothing movable is left the target becomes the active
 * location (and the private location, and the target of every rule that named
 * the source). Other processes learn that within one runtime refresh, so the
 * job waits longer than that and sweeps again for rows written to the source
 * in between, before it calls the migration complete.
 *
 * ## What it never does
 *
 * It never deletes at the source. That is {@link requestSourceDeletion}: a
 * separate, explicit, audited step, which removes only keys this migration
 * copied or found present, only where no row at the source still names them,
 * and only after checking the target still holds them.
 */

/** Rows read per query. */
export const MIGRATION_BATCH = 100;
/** A pass that keeps moving rows is allowed this many times before the job stops passing. */
export const MIGRATION_MAX_PASSES = 10;

/**
 * What the job does after activating, before its last sweep: wait longer than
 * one runtime refresh, so every process writes to the target from then on. A
 * test replaces it to write a row to the source inside that window.
 */
const waitForEveryProcess = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, STORAGE_RUNTIME_REFRESH_MS * 2));
let settle: () => Promise<void> = waitForEveryProcess;
export function setMigrationSettleForTests(fn: (() => Promise<void>) | null): void {
  settle = fn ?? waitForEveryProcess;
}

/** A hook a test uses to act between a row's copy and its flip (a rendezvous, not a delay). */
type BetweenCopyAndFlip = (table: string, row: SourceRow) => Promise<void>;
let betweenCopyAndFlip: BetweenCopyAndFlip | null = null;
export function setBetweenCopyAndFlipForTests(hook: BetweenCopyAndFlip | null): void {
  betweenCopyAndFlip = hook;
}

export interface StartMigrationInput {
  source: string;
  target: string;
  dryRun?: boolean;
  activate?: boolean;
}

/** The tables the migration moves; refuses when one records a location and has no registered keys. */
async function objectTables(): Promise<string[]> {
  const tables = (await tablesRecordingLocation()).filter((t) => !LOCATION_RULE_TABLES.has(t));
  const unknown = tables.filter((t) => !(t in STORED_OBJECT_TABLES));
  if (unknown.length > 0) {
    throw new ConflictError({
      messageKey: "storage.migration_unknown_table",
      params: { tables: unknown.join(", ") },
    });
  }
  return tables;
}

/** Rows that name no location (written before #158 and not yet stamped) make a migration unsafe. */
async function assertEveryRowRecorded(tables: readonly string[]): Promise<void> {
  const unrecorded = (await countObjectsByLocation(tables)).filter(
    (row) => row.location === null && row.count > 0,
  );
  if (unrecorded.length > 0) {
    // A null resolves to the environment's location: a migration would not see those rows,
    // and clearing that location would delete their only copy.
    throw new ConflictError({ messageKey: "storage.migration_unrecorded" });
  }
}

/**
 * Activation may run only from the active location, and only where it would not
 * send private files to a public one: the private location following the active
 * one, or naming the source, and any private upload rule naming the source would
 * all land on the target.
 */
async function assertActivatable(source: string, target: string): Promise<void> {
  const config = await findStorageConfig();
  if (!config) throw new ConflictError({ messageKey: "storage.not_initialised" });
  if (config.activeLocation !== source) {
    throw new ConflictError({
      messageKey: "storage.migration_activate_not_active",
      params: { name: source, active: config.activeLocation },
    });
  }
  if (!isPublicLocation(target)) return;
  const privateFollows = config.privateLocation === null || config.privateLocation === source;
  if (privateFollows || (await countPoliciesTargeting(source, true)) > 0) {
    throw new ConflictError({
      messageKey: "storage.migration_activate_public",
      params: { name: target },
    });
  }
}

/** Ask for a migration (or a dry run). Checks what can be checked before the worker starts. */
export async function startMigration(
  input: StartMigrationInput,
  actorId: string,
): Promise<StorageMigration> {
  const { source, target } = input;
  for (const name of [source, target]) {
    if (!isLocationConfigured(name)) {
      throw new NotFoundError({ messageKey: "storage.location_not_found", params: { name } });
    }
  }
  if (source === target || locationIdentity(source) === locationIdentity(target)) {
    // Two names for one store: clearing the "source" would delete the only copy.
    throw new ConflictError({ messageKey: "storage.migration_same_store" });
  }
  const tables = await objectTables();
  await assertEveryRowRecorded(tables);
  if (input.activate && !input.dryRun) await assertActivatable(source, target);
  if (isPublicLocation(target)) {
    const counts = await countRowsAt(tables, source);
    if (Object.values(counts).some((c) => c.private > 0)) {
      throw new ConflictError({
        messageKey: "storage.migration_private_to_public",
        params: { name: target },
      });
    }
  }
  const migration = await createStorageMigration({
    source,
    target,
    dryRun: input.dryRun ?? false,
    activate: !input.dryRun && (input.activate ?? false),
    startedById: actorId,
  });
  if (!migration) throw new ConflictError({ messageKey: "storage.migration_in_progress" });
  try {
    await enqueueStorageMigration(STORAGE_MIGRATE_JOB, migration.id);
  } catch (error) {
    // A row left QUEUED with no job would refuse every later migration.
    await updateStorageMigration(migration.id, {
      status: "FAILED",
      lastError: "the job could not be queued",
      finishedAt: new Date(),
    });
    throw error;
  }
  return migration;
}

/**
 * Stop a migration. One still queued has started nothing, so it ends here: with
 * no worker to see the flag it stayed `QUEUED` for ever and refused every new
 * one (#339). A running one is asked to stop between rows, by its worker.
 */
export async function cancelMigration(id: string): Promise<StorageMigration> {
  const migration = await findStorageMigration(id);
  if (!migration) throw new NotFoundError({ messageKey: "storage.migration_not_found" });
  // One conditional write each, so a worker that takes the job now either finds it
  // ended or is asked to stop: it never runs a migration that says cancelled.
  if (
    await transitionStorageMigration(id, ["QUEUED"], { cancelRequested: true, status: "CANCELLED" })
  ) {
    await finish(migration, "CANCELLED");
    return (await findStorageMigration(id))!;
  }
  const asked = await transitionStorageMigration(id, ["RUNNING"], {
    cancelRequested: true,
  });
  if (!asked) {
    throw new ConflictError({
      messageKey: "storage.migration_not_running",
      terms: { status: `storage.migration_status.${migration.status}` },
    });
  }
  return (await findStorageMigration(id))!;
}

/** A migration that ended, whatever way: its copies are safe to clear by the per-key guards. */
const ENDED: readonly StorageMigration["status"][] = ["COMPLETED", "FAILED", "CANCELLED"];

/**
 * Ask for the source's copies to be removed. Refused unless the migration
 * completed and moved objects, and while anything still sends new files to the
 * source: the active, private, fallback or mirror location, or an upload rule.
 */
export async function requestSourceDeletion(
  id: string,
  actorId: string,
): Promise<StorageMigration> {
  const migration = await findStorageMigration(id);
  if (!migration) throw new NotFoundError({ messageKey: "storage.migration_not_found" });
  if (!ENDED.includes(migration.status) || migration.dryRun) {
    throw new ConflictError({
      messageKey: "storage.migration_not_completed",
      params: { status: migration.dryRun ? "DRY_RUN" : migration.status },
      terms: {
        status: `storage.migration_status.${migration.dryRun ? "DRY_RUN" : migration.status}`,
      },
    });
  }
  if (migration.sourceDeleteRequestedAt) {
    throw new ConflictError({ messageKey: "storage.source_deletion_requested" });
  }
  const config = await findStorageConfig();
  const pointing = [
    // The stored configuration, not this process's snapshot of it, which may be 15 s old.
    (config?.activeLocation ?? activeLocation()) === migration.source && "active",
    (config?.privateLocation ?? config?.activeLocation ?? privateLocation()) === migration.source &&
      "private",
    config?.fallbackLocation === migration.source && "fallback",
    config?.mirrorLocation === migration.source && "mirror",
    (await countPoliciesTargeting(migration.source)) > 0 && "upload_policies",
  ].filter((use) => use !== false);
  if (pointing.length > 0) {
    throw new ConflictError({
      messageKey: "storage.source_in_use",
      params: { name: migration.source },
      terms: { by: pointing.map((use) => `storage.location_use.${use}`) },
      details: { by: pointing },
    });
  }
  await assertEveryRowRecorded(await objectTables());
  const claimed = await claimSourceDeletion(id, ENDED, actorId);
  if (!claimed) throw new ConflictError({ messageKey: "storage.source_deletion_requested" });
  try {
    await enqueueStorageMigration(STORAGE_DELETE_SOURCE_JOB, id);
  } catch (error) {
    // Unclaimed, so the operator can ask again.
    await updateStorageMigration(id, { sourceDeleteRequestedAt: null, sourceDeletedById: null });
    throw error;
  }
  return (await findStorageMigration(id))!;
}

// --- the worker's side -------------------------------------------------------

interface Copied {
  status: "COPIED" | "PRESENT" | "ABSENT" | "FAILED";
  bytes: bigint | null;
  sha256: string | null;
  wroteTarget: boolean;
  error: string | null;
}

/** Read an object to its end, hashing it. */
async function hashObject(
  store: MediaStorage,
  key: string,
): Promise<{ sha256: string; bytes: bigint }> {
  const object = await store.getObject(key);
  return hashStream(object.body);
}

async function hashStream(body: Readable): Promise<{ sha256: string; bytes: bigint }> {
  const hash = createHash("sha256");
  let bytes = 0n;
  for await (const chunk of body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as ArrayBufferLike);
    hash.update(buffer);
    bytes += BigInt(buffer.length);
  }
  return { sha256: hash.digest("hex"), bytes };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
}

/** Copy one key from source to target, verified by SHA-256 on both sides. */
export async function copyVerified(
  source: MediaStorage,
  target: MediaStorage,
  key: string,
): Promise<Copied> {
  const none = { bytes: null, sha256: null, wroteTarget: false };
  try {
    const at = await source.headObject(key);
    if (at === null) return { status: "ABSENT", ...none, error: null };
    if ((await target.headObject(key)) !== null) {
      const [from, there] = await Promise.all([hashObject(source, key), hashObject(target, key)]);
      if (from.sha256 === there.sha256) {
        return {
          status: "PRESENT",
          bytes: from.bytes,
          sha256: from.sha256,
          wroteTarget: false,
          error: null,
        };
      }
      return {
        status: "FAILED",
        ...none,
        error: "a different object is already at the target under this key; it was left as it is",
      };
    }
    const object = await source.getObject(key);
    const hash = createHash("sha256");
    let bytes = 0n;
    const tee = new PassThrough();
    object.body.on("data", (chunk: Buffer) => {
      hash.update(chunk);
      bytes += BigInt(chunk.length);
    });
    object.body.on("error", (err) => tee.destroy(err));
    object.body.pipe(tee);
    await target.putStream({
      body: tee,
      key,
      contentType: object.contentType ?? at.contentType ?? "application/octet-stream",
      ...(object.contentLength !== undefined ? { contentLength: object.contentLength } : {}),
    });
    const sha256 = hash.digest("hex");
    const back = await hashObject(target, key);
    if (back.sha256 !== sha256 || back.bytes !== bytes) {
      await target.delete(key).catch(() => undefined);
      return { status: "FAILED", ...none, error: "the copy read back from the target differs" };
    }
    return { status: "COPIED", bytes, sha256, wroteTarget: true, error: null };
  } catch (error) {
    return { status: "FAILED", ...none, error: message(error) };
  }
}

interface PassCounts {
  moved: number;
  skipped: number;
  failed: number;
  copied: number;
  bytes: bigint;
  cancelled: boolean;
}

/** Remove the copies a lost flip left at the target, where no row there names them. */
async function undoCopies(
  tables: readonly string[],
  target: string,
  store: MediaStorage,
  wrote: readonly string[],
): Promise<void> {
  for (const key of wrote) {
    if (await keyReferencedAt(tables, target, key)) continue;
    await store.delete(key).catch(() => undefined);
  }
}

async function onePass(
  migration: StorageMigration,
  tables: readonly string[],
): Promise<PassCounts> {
  const source = rawStorageFor(migration.source);
  const target = rawStorageFor(migration.target);
  const targetIsPublic = isPublicLocation(migration.target);
  const counts: PassCounts = {
    moved: 0,
    skipped: 0,
    failed: 0,
    copied: 0,
    bytes: 0n,
    cancelled: false,
  };
  let reported = { ...counts };
  // Progress the panel can read while a long pass runs, and the end's own numbers.
  const report = async () => {
    await updateStorageMigration(migration.id, {
      rowsMoved: { increment: counts.moved - reported.moved },
      rowsSkipped: { increment: counts.skipped - reported.skipped },
      objectsCopied: { increment: counts.copied - reported.copied },
      bytesCopied: { increment: counts.bytes - reported.bytes },
    });
    reported = { ...counts };
  };

  for (const table of tables) {
    // A pass ends at the rows that were there when it reached the table: one
    // written meanwhile is the next pass's, so a source still being written to
    // cannot hold one pass open for ever.
    const upTo = await lastIdAt(table, migration.source);
    if (upTo === null) continue;
    let after = "";
    for (;;) {
      const rows = await rowsAt(table, migration.source, after, MIGRATION_BATCH, upTo);
      if (rows.length === 0) break;
      for (const row of rows) {
        // Checked before every row: a cancel takes effect within one row's copy.
        if (await cancelRequested(migration.id)) {
          // What this batch moved before the cancel is counted too (#339).
          await report();
          return { ...counts, cancelled: true };
        }
        after = row.id;
        const base = { migrationId: migration.id, tableName: table, rowId: row.id };
        if (row.isPrivate && targetIsPublic) {
          for (const key of row.keys) {
            await recordMigrationItem({
              ...base,
              key,
              status: "FAILED",
              error: "a private file is never moved to a public location",
            });
          }
          counts.failed += 1;
          continue;
        }
        const results: [string, Copied][] = [];
        for (const key of row.keys) results.push([key, await copyVerified(source, target, key)]);
        const absentAllowed = table === "upload_grants";
        const broken = results.find(
          ([, r]) => r.status === "FAILED" || (r.status === "ABSENT" && !absentAllowed),
        );
        const wrote = results.filter(([, r]) => r.wroteTarget).map(([key]) => key);

        if (broken) {
          await undoCopies(tables, migration.target, target, wrote);
          for (const [key, r] of results) {
            await recordMigrationItem({
              ...base,
              key,
              status: "FAILED",
              bytes: r.bytes,
              sha256: r.sha256,
              wroteTarget: false,
              error:
                key === broken[0]
                  ? (broken[1].error ?? "no object at the source under this key")
                  : "another object of this row could not be moved",
            });
          }
          counts.failed += 1;
          continue;
        }

        if (betweenCopyAndFlip) await betweenCopyAndFlip(table, row);
        const moved = await moveRow(
          table,
          row.id,
          migration.source,
          migration.target,
          row.fingerprint,
        );
        if (!moved) {
          // Changed or gone since it was read: what this pass wrote for it is removed.
          await undoCopies(tables, migration.target, target, wrote);
          counts.skipped += 1;
          continue;
        }
        for (const [key, r] of results) {
          await recordMigrationItem({ ...base, ...r, key });
          if (r.wroteTarget) {
            counts.copied += 1;
            counts.bytes += r.bytes ?? 0n;
          }
        }
        counts.moved += 1;
      }
      await report();
    }
  }
  return counts;
}

async function finish(
  migration: StorageMigration,
  status: "COMPLETED" | "FAILED" | "CANCELLED",
  extra: {
    lastError?: string | null;
    activated?: Record<string, string | number | null> | null;
  } = {},
): Promise<void> {
  const done = await updateStorageMigration(migration.id, {
    status,
    finishedAt: new Date(),
    ...(extra.lastError !== undefined ? { lastError: extra.lastError } : {}),
  });
  await recordAudit({
    actorId: migration.startedById,
    action: AuditAction.StorageMigrationFinished,
    targetType: AuditTargetType.StorageMigration,
    targetId: migration.id,
    metadata: {
      status,
      source: migration.source,
      target: migration.target,
      dryRun: migration.dryRun,
      rowsMoved: done.rowsMoved,
      rowsSkipped: done.rowsSkipped,
      rowsFailed: done.rowsFailed,
      objectsCopied: done.objectsCopied,
      bytesCopied: done.bytesCopied.toString(),
      activated: extra.activated ?? null,
    },
  });
}

/** Passes until one moves nothing; counters are added to the row after each. */
async function drain(
  migration: StorageMigration,
  tables: readonly string[],
): Promise<{ cancelled: boolean; failed: number; unsettled: boolean }> {
  for (let pass = 0; pass < MIGRATION_MAX_PASSES; pass += 1) {
    const counts = await onePass(migration, tables);
    await updateStorageMigration(migration.id, { rowsFailed: counts.failed });
    if (counts.cancelled) return { cancelled: true, failed: counts.failed, unsettled: false };
    if (counts.moved === 0 && counts.skipped === 0) {
      return { cancelled: false, failed: counts.failed, unsettled: false };
    }
  }
  // The last pass still moved or retook rows: something keeps writing to the source.
  return { cancelled: false, failed: 0, unsettled: true };
}

function drainFailure(
  migration: StorageMigration,
  outcome: { failed: number; unsettled: boolean },
) {
  if (outcome.unsettled) {
    return `rows were still being written to ${migration.source} after ${MIGRATION_MAX_PASSES} passes`;
  }
  if (outcome.failed > 0) {
    return `${outcome.failed} row(s) could not be moved and stay at ${migration.source}`;
  }
  return null;
}

/** The worker's entry for one migration. Safe to run again on the same row. */
export async function runMigration(id: string): Promise<void> {
  const found = await findStorageMigration(id);
  if (!found || !["QUEUED", "RUNNING"].includes(found.status)) return;
  await transitionStorageMigration(id, ["QUEUED"], { status: "RUNNING", startedAt: new Date() });
  const migration = (await findStorageMigration(id))!;
  if (migration.cancelRequested) return finish(migration, "CANCELLED");

  let tables: string[];
  try {
    tables = await objectTables();
  } catch (error) {
    return finish(migration, "FAILED", { lastError: message(error) });
  }

  const counted = await countRowsAt(tables, migration.source);
  if (migration.rowsTotal === 0) {
    await updateStorageMigration(id, {
      rowsTotal: Object.values(counted).reduce((sum, c) => sum + c.rows, 0),
      tables: counted,
    });
  }
  if (migration.dryRun) return finish(migration, "COMPLETED");

  let outcome = await drain(migration, tables);
  if (outcome.cancelled) return finish(migration, "CANCELLED");
  const firstFailure = drainFailure(migration, outcome);
  if (firstFailure) return finish(migration, "FAILED", { lastError: firstFailure });

  let activated: Record<string, string | number | null> | null = null;
  if (migration.activate) {
    try {
      await assertActivatable(migration.source, migration.target);
    } catch (error) {
      return finish(migration, "FAILED", {
        lastError: `moved everything, but did not activate: ${message(error)}`,
      });
    }
    const config = await findStorageConfig();
    const keepPrivate = config?.privateLocation ?? null;
    const nextPrivate = keepPrivate === migration.source ? migration.target : keepPrivate;
    await setActiveAndPrivateLocation(migration.target, nextPrivate, {
      fallbackLocation: config?.fallbackLocation ?? null,
      mirrorLocation: config?.mirrorLocation ?? null,
    });
    const policies = await repointPolicies(migration.source, migration.target);
    await loadStorageRuntime();
    activated = {
      activeFrom: config?.activeLocation ?? null,
      activeTo: migration.target,
      privateFrom: keepPrivate,
      privateTo: nextPrivate,
      policiesRepointed: policies,
      // Switched off with it: neither may be the active location (#356).
      ...(config?.fallbackLocation === migration.target ? { fallbackOff: migration.target } : {}),
      ...(config?.mirrorLocation === migration.target ? { mirrorOff: migration.target } : {}),
    };
    // Every process reloads within one refresh; rows they wrote to the source until then are swept.
    await settle();
    outcome = await drain(migration, tables);
    if (outcome.cancelled) return finish(migration, "CANCELLED", { activated });
    const lastFailure = drainFailure(migration, outcome);
    if (lastFailure) return finish(migration, "FAILED", { lastError: lastFailure, activated });
  }
  logger.info({ migrationId: id }, "storage migration completed");
  return finish(migration, "COMPLETED", { activated });
}

export { STORAGE_WRITE_GRACE_MS };
/** Journal entries the reconciliation settles per run. */
export const STORAGE_RECONCILE_BATCH = 500;

/**
 * A hook a test uses to act while a deleter holds a key's lock, after it has
 * decided and before it deletes: the moment a writer of the key must not slip
 * into (a rendezvous, not a delay).
 */
type WhileDeciding = (location: string, key: string) => Promise<void>;
let whileDeciding: WhileDeciding | null = null;
export function setWhileDecidingDeletionForTests(hook: WhileDeciding | null): void {
  whileDeciding = hook;
}

const young = (createdAt: Date, now: number) => now - createdAt.getTime() < STORAGE_WRITE_GRACE_MS;

/**
 * The worker's entry for the delete step.
 *
 * ## What it removes (#178)
 *
 * The keys the migration copied or found, and every key journaled at the
 * source (a writer's first copies there, an object written for a row that
 * then moved). Each is decided under the key's write lock, and kept when:
 *
 * - a write of it at the source is younger than {@link STORAGE_WRITE_GRACE_MS}:
 *   its row may not exist yet. The step does not finish; the hourly
 *   reconciliation runs it again until no such write is left;
 * - a row at the source still names it;
 * - the target does not hold it while a row elsewhere names it: the source's
 *   copy would be the only one.
 *
 * An object no row names anywhere is removed whether or not the target holds
 * it: a file deleted after its row moved left its source copy to nobody.
 *
 * ## Rows written to the source late
 *
 * A writer that chose the source before the flip (a slow upload, a process
 * whose view was a refresh old) writes its row there after the migration's last
 * sweep. Before deciding any key of a completed migration, the step moves those
 * rows the way the migration did, so the clearing leaves nothing unsynced.
 */
export async function runSourceDeletion(id: string, now = Date.now()): Promise<void> {
  let migration = await findStorageMigration(id);
  if (!migration || !migration.sourceDeleteRequestedAt || migration.sourceDeletedAt) return;
  const tables = await objectTables();
  if (migration.status === "COMPLETED" && isLocationConfigured(migration.target)) {
    await drain(migration, tables);
    migration = (await findStorageMigration(id))!;
  }
  const source = rawStorageFor(migration.source);
  const target = rawStorageFor(migration.target);
  const keys = [
    ...new Set([...(await deletableKeys(id)), ...(await journaledKeysAt(migration.source))]),
  ];
  let deleted = 0;
  let kept = 0;
  let waiting = 0;
  for (const key of keys) {
    const outcome = await withWriteLock(migration.source, key, async (entry) => {
      // A writer may be on its way to naming it: decided again on a later run.
      if (entry && young(entry.createdAt, now)) return "waiting";
      // A row at the source still names it (a row that failed, or one written since).
      if (await keyReferencedAt(tables, migration.source, key)) return "kept";
      // The source's copy is the only one of an object a row names.
      if ((await target.headObject(key)) === null && (await keyReferencedAnywhere(tables, key))) {
        return "kept";
      }
      if (whileDeciding) await whileDeciding(migration.source, key);
      await source.delete(key);
      await markSourceDeleted(id, key);
      await dropWrite(migration.source, key);
      return "deleted";
    });
    if (outcome === "deleted") deleted += 1;
    else if (outcome === "waiting") waiting += 1;
    else kept += 1;
  }
  await updateStorageMigration(id, {
    sourceObjectsDeleted: { increment: deleted },
    ...(waiting === 0 ? { sourceDeletedAt: new Date() } : {}),
  });
  if (waiting > 0) {
    logger.info(
      { migrationId: id, waiting },
      "storage: source clearing waits for writes still in flight at the source",
    );
    return;
  }
  await recordAudit({
    actorId: migration.sourceDeletedById,
    action: AuditAction.StorageSourceDeleted,
    targetType: AuditTargetType.StorageMigration,
    targetId: id,
    metadata: {
      source: migration.source,
      deleted: migration.sourceObjectsDeleted + deleted,
      kept,
    },
  });
}

export interface ReconcileReport {
  /** Entries whose object a row at their location names. */
  synced: number;
  /** Copies left at a location their row has left: the source clearing takes them. */
  leftBehind: number;
  /** Objects no row names anywhere, removed. */
  removed: number;
  /** Skipped: younger than the grace once locked, or at a location not configured. */
  skipped: number;
  /** Source clearings run again because they were waiting for writes in flight. */
  clearingsResumed: number;
}

/**
 * The hourly reconciliation of the write journal (#178), on the migration
 * queue, so it never runs beside a migration or a source clearing.
 *
 * Each journaled write past {@link STORAGE_WRITE_GRACE_MS} is settled under its
 * key's lock:
 *
 * - **synced** — a row at its location names the object: the entry goes;
 * - **left behind** — no row there names it, a row elsewhere does: a copy a
 *   race left at a location its row has left (a regeneration's first cut, an
 *   upload whose row a migration moved). Kept, and marked, for that source's
 *   clearing, which is the explicit, audited step that deletes at a source;
 * - **an orphan** — no row names it anywhere: the object is removed. This is
 *   the purge of what no row names, and the only one: it looks at nothing but
 *   what this instance's own writers journaled.
 *
 * It does nothing while any row records no location (D): such a row names its
 * key at a location no query here can see.
 */
export async function reconcileStorageWrites(
  now = Date.now(),
  batch = STORAGE_RECONCILE_BATCH,
): Promise<ReconcileReport> {
  const report: ReconcileReport = {
    synced: 0,
    leftBehind: 0,
    removed: 0,
    skipped: 0,
    clearingsResumed: 0,
  };
  const tables = await objectTables();
  const unrecorded = (await countObjectsByLocation(tables)).some(
    (row) => row.location === null && row.count > 0,
  );
  if (unrecorded) return report;

  for (const pending of await findPendingSourceDeletions()) {
    await runSourceDeletion(pending, now);
    report.clearingsResumed += 1;
  }

  const before = new Date(now - STORAGE_WRITE_GRACE_MS);
  // Every page, not one: every write on the instance is journaled, so one batch an hour would
  // fall behind. Paged by cursor, so what is skipped does not come back at the head of the next.
  let after: JournalCursor | undefined;
  for (;;) {
    const page = await unsettledWritesBefore(before, batch, after);
    if (page.length === 0) break;
    after = page[page.length - 1]!;
    for (const candidate of page) await reconcileOne(candidate);
  }
  if (report.removed + report.leftBehind > 0) {
    logger.info({ ...report }, "storage: the write journal was reconciled");
  }
  return report;

  async function reconcileOne(candidate: JournalEntry): Promise<void> {
    if (!isLocationConfigured(candidate.location)) {
      report.skipped += 1;
      return;
    }
    const outcome = await withWriteLock(candidate.location, candidate.key, async (entry) => {
      // Gone, renewed or settled since it was listed: a later run decides again.
      if (!entry || entry.leftBehind || young(entry.createdAt, now)) return "skipped";
      if (await keyReferencedAt(tables, candidate.location, candidate.key)) {
        await dropWrite(candidate.location, candidate.key, entry.createdAt);
        return "synced";
      }
      if (await keyReferencedAnywhere(tables, candidate.key)) {
        await markLeftBehind(candidate.location, candidate.key, entry.createdAt);
        return "leftBehind";
      }
      if (whileDeciding) await whileDeciding(candidate.location, candidate.key);
      await rawStorageFor(candidate.location).delete(candidate.key);
      await dropWrite(candidate.location, candidate.key, entry.createdAt);
      return "removed";
    });
    report[outcome] += 1;
  }
}

// --- reads -------------------------------------------------------------------

const MIGRATION_LIST = "storage-migrations";

export type StorageMigrationDto = ReturnType<typeof toMigrationDto>;

export function toMigrationDto(row: StorageMigration) {
  return {
    id: row.id,
    source: row.source,
    target: row.target,
    dryRun: row.dryRun,
    activate: row.activate,
    status: row.status,
    cancelRequested: row.cancelRequested,
    rowsTotal: row.rowsTotal,
    rowsMoved: row.rowsMoved,
    rowsSkipped: row.rowsSkipped,
    rowsFailed: row.rowsFailed,
    objectsCopied: row.objectsCopied,
    bytesCopied: row.bytesCopied.toString(),
    tables: row.tables as Record<string, { rows: number; private: number }>,
    lastError: row.lastError,
    startedById: row.startedById,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    sourceDeleteRequestedAt: row.sourceDeleteRequestedAt,
    sourceDeletedAt: row.sourceDeletedAt,
    sourceObjectsDeleted: row.sourceObjectsDeleted,
  };
}

export async function getMigration(id: string): Promise<StorageMigrationDto> {
  const row = await findStorageMigration(id);
  if (!row) throw new NotFoundError({ messageKey: "storage.migration_not_found" });
  return toMigrationDto(row);
}

export async function latestMigration(): Promise<StorageMigrationDto | null> {
  const row = await latestStorageMigration();
  return row ? toMigrationDto(row) : null;
}

export async function listMigrations(query: CursorRequest) {
  const resolved = resolveCursor(MIGRATION_LIST, query);
  const rows = await listStorageMigrations(resolved.after, resolved.take);
  const page = cursorPage(MIGRATION_LIST, rows, resolved, (row) => ({
    key: row.createdAt,
    id: row.id,
  }));
  return { ...page, items: page.items.map(toMigrationDto) };
}

// --- the window: fallback reads and mirror writes ------------------------------

/**
 * Choose the fallback or the mirror location (#158 B); null turns it off.
 *
 * Either must be configured and must not be the active location (a fallback
 * to itself reads nothing; a mirror of itself writes twice to one place). A
 * mirror receives private files, so it is never a public location. The mirror it
 * was is remembered, and every later delete is repeated there (#346).
 */
export async function chooseWindowLocation(
  role: "fallback" | "mirror",
  location: string | null,
): Promise<{ from: string | null; to: string | null }> {
  const config = await findStorageConfig();
  if (!config) throw new ConflictError({ messageKey: "storage.not_initialised" });
  if (location !== null) {
    if (!isLocationConfigured(location)) {
      throw new NotFoundError({
        messageKey: "storage.location_not_found",
        params: { name: location },
      });
    }
    if (location === config.activeLocation) {
      throw new ConflictError({
        messageKey: "storage.window_location_invalid",
        params: { name: location, role },
      });
    }
    if (role === "mirror" && isPublicLocation(location)) {
      throw new ConflictError({ messageKey: "storage.mirror_public", params: { name: location } });
    }
  }
  const from = role === "fallback" ? config.fallbackLocation : config.mirrorLocation;
  if (role === "fallback") {
    await setFallbackLocation(location);
  } else {
    const former = new Set([...config.formerMirrors, ...(from ? [from] : [])]);
    // The mirror itself takes every delete, so it is not a former one meanwhile.
    if (location) former.delete(location);
    await setMirrorLocation(location, [...former].sort());
  }
  await loadStorageRuntime();
  return { from, to: location };
}

/**
 * A job that will not run again: its last attempt failed, or it stalled past
 * the limit. A migration left `RUNNING` would refuse every later one (one in
 * flight at a time), so it ends `FAILED`, and a new migration takes what is
 * left; a delete step is unclaimed, so it can be asked for again.
 */
export async function abandonStorageJob(step: string, id: string, reason: string): Promise<void> {
  const migration = await findStorageMigration(id);
  if (!migration) return;
  if (step === STORAGE_DELETE_SOURCE_JOB) {
    if (migration.sourceDeletedAt) return;
    await updateStorageMigration(id, {
      sourceDeleteRequestedAt: null,
      sourceDeletedById: null,
      lastError: `clearing the source stopped: ${reason.slice(0, 300)}`,
    });
    return;
  }
  if (migration.status !== "QUEUED" && migration.status !== "RUNNING") return;
  await finish(migration, "FAILED", { lastError: `the job stopped: ${reason.slice(0, 300)}` });
}
