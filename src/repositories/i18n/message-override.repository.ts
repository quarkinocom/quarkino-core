import { prisma } from "../../database/prisma.js";
import { isUniqueViolationOn } from "../../database/unique-violation.js";
import { captureChange, type CaptureOperation } from "../../services/history/capture.js";

/**
 * The instance's message overrides (#20 D14, ADR D-012 C).
 *
 * Every read here is of the INSTANCE's rows (`organization_id IS NULL`), the
 * only scope the CHECK constraint allows today. When organisation scope is
 * built, each of these gains an argument, not a new path.
 */

export interface MessageOverrideRow {
  id: string;
  locale: string;
  key: string;
  message: string;
  baseDigest: string;
  createdById: string | null;
  updatedById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const ROW = {
  id: true,
  locale: true,
  key: true,
  message: true,
  baseDigest: true,
  createdById: true,
  updatedById: true,
  createdAt: true,
  updatedAt: true,
} as const;

const INSTANCE = { organizationId: null };

/** Every instance override, by locale then key: what a process's snapshot is built from. */
export function listInstanceMessageOverrides(): Promise<MessageOverrideRow[]> {
  return prisma.messageOverride.findMany({
    where: INSTANCE,
    select: ROW,
    orderBy: [{ locale: "asc" }, { key: "asc" }],
  });
}

/** What a process's snapshot is built from: the five columns it reads. */
export interface MessageOverrideSnapshotRow {
  locale: string;
  key: string;
  message: string;
  baseDigest: string;
  updatedAt: Date;
}

/**
 * Every instance override, as a reload reads it (D-012 E: 5,000 rows under
 * 50 ms). Raw and narrow on purpose: decoding the full rows through the client
 * took most of a reload's time, measured (#20 D14).
 */
export function snapshotInstanceMessageOverrides(): Promise<MessageOverrideSnapshotRow[]> {
  return prisma.$queryRaw<MessageOverrideSnapshotRow[]>`
    SELECT "locale", "key", "message", "base_digest" AS "baseDigest", "updated_at" AS "updatedAt"
    FROM "message_overrides"
    WHERE "organization_id" IS NULL`;
}

/** The fingerprint of a set of rows, as `instanceMessageOverrideFingerprint` answers it. */
export function fingerprintOf(rows: readonly { updatedAt: Date }[]): string {
  let latest: Date | null = null;
  for (const row of rows) if (!latest || row.updatedAt > latest) latest = row.updatedAt;
  return `${rows.length}:${latest?.toISOString() ?? "-"}`;
}

/** One instance override, or null. */
export function findInstanceMessageOverride(
  locale: string,
  key: string,
): Promise<MessageOverrideRow | null> {
  return prisma.messageOverride.findFirst({ where: { ...INSTANCE, locale, key }, select: ROW });
}

/** How many overrides the instance holds, for the cap. */
export function countInstanceMessageOverrides(): Promise<number> {
  return prisma.messageOverride.count({ where: INSTANCE });
}

/**
 * The count and the latest change of the instance's overrides (D-012 E).
 *
 * What a process compares when the version stamp cannot be trusted: a delete
 * changes the count, and a create or an edit moves the latest change.
 */
export async function instanceMessageOverrideFingerprint(): Promise<string> {
  const result = await prisma.messageOverride.aggregate({
    where: INSTANCE,
    _count: { _all: true },
    _max: { updatedAt: true },
  });
  return `${result._count._all}:${result._max.updatedAt?.toISOString() ?? "-"}`;
}

/** What one save asks for. */
export interface MessageOverrideWrite {
  locale: string;
  key: string;
  message: string;
  baseDigest: string;
  actorId: string | null;
  /** `RESTORE` when the save puts back a recorded value (`/admin/history`). */
  operation?: CaptureOperation;
}

/**
 * Create or replace one override, with its history in the same transaction.
 *
 * Saving the text it already holds, against the same base, writes nothing and
 * answers `changed: false`, so a repeated PUT is not a change in the history.
 */
/**
 * Set or replace one override, in one transaction with its history.
 *
 * Two first writes of one key race: both find no row, and the second insert
 * loses at the unique index. A PUT sets or replaces, so the loser is run again
 * once, finds the winner's row and replaces it, as it would have a moment
 * later. Last write wins, as between any two writes of one key.
 */
export async function saveInstanceMessageOverride(
  write: MessageOverrideWrite,
): Promise<{ before: MessageOverrideRow | null; after: MessageOverrideRow; changed: boolean }> {
  try {
    return await saveOnce(write);
  } catch (error) {
    if (!isUniqueViolationOn(error, "message_overrides_scope_locale_key_key")) throw error;
    return saveOnce(write);
  }
}

function saveOnce(
  write: MessageOverrideWrite,
): Promise<{ before: MessageOverrideRow | null; after: MessageOverrideRow; changed: boolean }> {
  return prisma.$transaction(async (tx) => {
    const before = await tx.messageOverride.findFirst({
      where: { ...INSTANCE, locale: write.locale, key: write.key },
      select: ROW,
    });
    if (before && before.message === write.message && before.baseDigest === write.baseDigest) {
      return { before, after: before, changed: false };
    }
    const after = before
      ? await tx.messageOverride.update({
          where: { id: before.id },
          data: {
            message: write.message,
            baseDigest: write.baseDigest,
            updatedById: write.actorId,
          },
          select: ROW,
        })
      : await tx.messageOverride.create({
          data: {
            locale: write.locale,
            key: write.key,
            message: write.message,
            baseDigest: write.baseDigest,
            createdById: write.actorId,
            updatedById: write.actorId,
          },
          select: ROW,
        });
    await captureChange(tx, "message_override", {
      before,
      after,
      ...(write.operation ? { operation: write.operation } : {}),
    });
    return { before, after, changed: true };
  });
}

/** Delete one override, with its history; null when there was none. */
export function deleteInstanceMessageOverride(
  locale: string,
  key: string,
): Promise<MessageOverrideRow | null> {
  return prisma.$transaction(async (tx) => {
    const before = await tx.messageOverride.findFirst({
      where: { ...INSTANCE, locale, key },
      select: ROW,
    });
    if (!before) return null;
    // Conditional (#842): a concurrent removal already took it, and the loser
    // of that race is answered as a caller who was second, not with a 500.
    const { count } = await tx.messageOverride.deleteMany({ where: { id: before.id } });
    if (count === 0) return null;
    await captureChange(tx, "message_override", { before, after: null });
    return before;
  });
}
