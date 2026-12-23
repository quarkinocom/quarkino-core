import { prisma } from "../../database/prisma.js";

/**
 * The write journal (#178): which object a writer is about to put where.
 *
 * Every call that decides an object may be deleted, and every journal write,
 * holds a transaction-scoped advisory lock on the (location, key) pair. That is
 * what makes "no row names it, so delete it" safe against a writer of the same
 * key: the writer's journal row waits for the deleter to finish, so its bytes
 * land after the delete; or the deleter, waiting for the writer, reads the
 * journal row and keeps the object.
 */

/** The lock's name: a location name never holds a colon, so the pair reads back one way. */
const lockName = (location: string, key: string) => `storage-write:${location}:${key}`;

/** How long a deleter may hold one key's lock: a check, and one delete at a store. */
const LOCK_TIMEOUT_MS = 30_000;

/** Record (or renew) a write about to happen, under the pair's lock. */
export async function journalWrite(location: string, key: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockName(location, key)}, 0))`;
    await tx.$executeRaw`
      INSERT INTO "storage_writes" ("id", "location", "key", "created_at", "left_behind")
      VALUES (${`sw_${crypto.randomUUID()}`}, ${location}, ${key}, now(), false)
      ON CONFLICT ("location", "key") DO UPDATE SET "created_at" = now(), "left_behind" = false`;
  });
}

/** One entry, as the pair's lock holder reads it. */
export interface JournalEntry {
  location: string;
  key: string;
  createdAt: Date;
  leftBehind: boolean;
}

/**
 * Run `decide` holding the pair's lock, with the pair's journal entry as it is
 * now (null when there is none). A writer of the same pair waits until it ends.
 */
export async function withWriteLock<T>(
  location: string,
  key: string,
  decide: (entry: JournalEntry | null) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockName(location, key)}, 0))`;
      const entry = await tx.storageWrite.findUnique({
        where: { location_key: { location, key } },
        select: { location: true, key: true, createdAt: true, leftBehind: true },
      });
      return decide(entry);
    },
    { timeout: LOCK_TIMEOUT_MS, maxWait: LOCK_TIMEOUT_MS },
  );
}

/** Entries the reconciliation has not settled, written before `before`, oldest first. */
export function unsettledWritesBefore(before: Date, limit: number): Promise<JournalEntry[]> {
  return prisma.storageWrite.findMany({
    where: { leftBehind: false, createdAt: { lt: before } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: limit,
    select: { location: true, key: true, createdAt: true, leftBehind: true },
  });
}

/** Every key journaled at a location: what a source clearing must look at besides its own manifest. */
export async function journaledKeysAt(location: string): Promise<string[]> {
  const rows = await prisma.storageWrite.findMany({
    where: { location },
    select: { key: true },
    orderBy: { key: "asc" },
  });
  return rows.map((row) => row.key);
}

/** Forget one entry, only as it was read: a write renewed since stays. */
export async function dropWrite(location: string, key: string, readAt?: Date): Promise<void> {
  await prisma.storageWrite.deleteMany({
    where: { location, key, ...(readAt ? { createdAt: readAt } : {}) },
  });
}

export async function markLeftBehind(location: string, key: string, readAt: Date): Promise<void> {
  await prisma.storageWrite.updateMany({
    where: { location, key, createdAt: readAt },
    data: { leftBehind: true },
  });
}
