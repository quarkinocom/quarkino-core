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

/**
 * How long a writer may wait for the pair's lock and record its entry: past the
 * longest a deleter may hold it, so a slow delete at a store delays an upload
 * rather than failing it (Prisma's default is 5 s).
 */
const WRITER_TIMEOUT_MS = LOCK_TIMEOUT_MS + 10_000;

/** Record (or renew) a write about to happen, under the pair's lock. */
export async function journalWrite(location: string, key: string): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockName(location, key)}, 0))`;
      await tx.$executeRaw`
      INSERT INTO "storage_writes" ("id", "location", "key", "created_at", "left_behind")
      VALUES (${`sw_${crypto.randomUUID()}`}, ${location}, ${key}, now(), false)
      ON CONFLICT ("location", "key") DO UPDATE SET "created_at" = now(), "left_behind" = false`;
    },
    { timeout: WRITER_TIMEOUT_MS, maxWait: LOCK_TIMEOUT_MS },
  );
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
/** Where a page of the journal ends: the next page starts after it. */
export interface JournalCursor {
  createdAt: Date;
  id: string;
}

/**
 * One page of the entries written before `before` and not yet settled, oldest
 * first, after `after`. Paged by (created_at, id) rather than re-read from the
 * start, so an entry the reconciliation leaves (an unconfigured location) does
 * not hold the head of every page.
 */
export function unsettledWritesBefore(
  before: Date,
  limit: number,
  after?: JournalCursor,
): Promise<(JournalEntry & { id: string })[]> {
  return prisma.storageWrite.findMany({
    where: {
      leftBehind: false,
      createdAt: { lt: before },
      ...(after
        ? {
            OR: [
              { createdAt: { gt: after.createdAt } },
              { createdAt: after.createdAt, id: { gt: after.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: limit,
    select: { id: true, location: true, key: true, createdAt: true, leftBehind: true },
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
