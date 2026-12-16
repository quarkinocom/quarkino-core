import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";

/**
 * Like/dislike persistence for UGC posts (M24) and for content entries
 * (M44 T44.2a). One reaction per (target, user) — a flip updates in place — and
 * the target's cached `likeCount`/`dislikeCount` are recomputed from the source
 * rows in the same transaction so they never drift.
 */

/**
 * Serialise everything that recounts one target (BUG-UGC-01, M44 T44.2a).
 *
 * ## Why a lock at all, when the recount is already in a transaction
 *
 * Under READ COMMITTED a statement reads the snapshot it began with. Twelve
 * overlapping transactions therefore each recount a table missing the eleven
 * reactions nobody has committed yet, and the last one to commit wins with a
 * number that was never true. That is not theoretical: twelve simultaneous
 * likes landed a cached count of six on the first run, while the source rows
 * were correctly twelve.
 *
 * Taking the row lock BEFORE the write means the recount that follows runs as a
 * later statement, with a fresh snapshot that includes everything committed by
 * whoever held the lock before us.
 *
 * The lock is per TARGET, so two people reacting to two different things never
 * wait on each other. Only two people reacting to the same thing in the same
 * instant do, for the duration of one statement.
 */
async function lockPost(client: LockClient, postId: string): Promise<void> {
  await client.$executeRaw(Prisma.sql`SELECT id FROM ugc_posts WHERE id = ${postId} FOR UPDATE`);
}

/** The same, for an entry. */
async function lockEntry(client: LockClient, entryId: string): Promise<void> {
  await client.$executeRaw(Prisma.sql`SELECT id FROM entries WHERE id = ${entryId} FOR UPDATE`);
}

/** The Prisma surface a lock or a recount needs — satisfied by the client and by a transaction. */
type LockClient = Pick<Prisma.TransactionClient, "$executeRaw" | "$queryRaw">;

/** Recount reactions for a post and write the cached counters (inside a tx). */
async function recount(tx: Prisma.TransactionClient, postId: string) {
  const grouped = await tx.ugcReaction.groupBy({
    by: ["value"],
    where: { postId },
    _count: { _all: true },
  });
  const likeCount = grouped.find((g) => g.value === 1)?._count._all ?? 0;
  const dislikeCount = grouped.find((g) => g.value === -1)?._count._all ?? 0;
  return tx.ugcPost.update({ where: { id: postId }, data: { likeCount, dislikeCount } });
}

/** Set a user's reaction on a post (+1 like / -1 dislike); returns the updated post. */
export function setReaction(postId: string, userId: string, value: 1 | -1) {
  return prisma.$transaction(async (tx) => {
    await lockPost(tx, postId);
    await tx.ugcReaction.upsert({
      where: { postId_userId: { postId, userId } },
      create: { postId, userId, value },
      update: { value },
    });
    return recount(tx, postId);
  });
}

/** Remove a user's reaction from a post (idempotent); returns the updated post. */
export function clearReaction(postId: string, userId: string) {
  return prisma.$transaction(async (tx) => {
    await lockPost(tx, postId);
    await tx.ugcReaction.deleteMany({ where: { postId, userId } });
    return recount(tx, postId);
  });
}

export function findReaction(postId: string, userId: string) {
  return prisma.ugcReaction.findUnique({ where: { postId_userId: { postId, userId } } });
}

/** A viewer's own reactions across a set of posts → `{ postId: value }` (for read DTOs). */
export async function myReactionsFor(
  postIds: string[],
  userId: string,
): Promise<Record<string, number>> {
  if (postIds.length === 0) return {};
  const rows = await prisma.ugcReaction.findMany({
    where: { postId: { in: postIds }, userId },
    select: { postId: true, value: true },
  });
  const out: Record<string, number> = {};
  // `postId` is nullable since M44 T44.2a generalised the target, and the
  // narrowing is the honest way to say what the query already guarantees: the
  // `where` above only matches post reactions.
  for (const r of rows) if (r.postId) out[r.postId] = r.value;
  return out;
}

// --- entries (M44 T44.2a) --------------------------------------------------

export interface EntryReactionTotals {
  likeCount: number;
  dislikeCount: number;
}

/**
 * Recompute an entry's cached reaction totals in ONE statement.
 *
 * A single `UPDATE ... SET x = (SELECT ...)` rather than "group by, then write
 * what we read": the latter is a read-then-write, and two concurrent reactions
 * doing it both read `n` and both write `n+1`. That is the precedent's
 * view-count race wearing different clothes, and AC5 exists to prove it does
 * not reappear here.
 *
 * One statement is necessary and NOT sufficient — see {@link lockEntry} for the
 * other half, which is the stale READ rather than the lost WRITE.
 */
async function recountEntry(client: LockClient, entryId: string): Promise<EntryReactionTotals> {
  const rows = await client.$queryRaw<EntryReactionTotals[]>(Prisma.sql`
    UPDATE entries e
    SET like_count = (
          SELECT COUNT(*) FROM ugc_reactions r WHERE r.entry_id = e.id AND r.value > 0
        ),
        dislike_count = (
          SELECT COUNT(*) FROM ugc_reactions r WHERE r.entry_id = e.id AND r.value < 0
        )
    WHERE e.id = ${entryId}
    RETURNING like_count AS "likeCount", dislike_count AS "dislikeCount"
  `);
  // `RETURNING` rather than a follow-up read: the fresh totals are a property
  // of the write that produced them, and fetching them again would be both a
  // second round trip and a second chance for them to be somebody else's
  // numbers by the time they arrive.
  return rows[0] ?? { likeCount: 0, dislikeCount: 0 };
}

/** Set a person's reaction on an entry (+1 / -1); returns the fresh totals. */
export function setEntryReaction(
  entryId: string,
  userId: string,
  value: number,
): Promise<EntryReactionTotals> {
  return prisma.$transaction(async (tx) => {
    await lockEntry(tx, entryId);
    await tx.ugcReaction.upsert({
      where: { entryId_userId: { entryId, userId } },
      create: { entryId, userId, value },
      update: { value },
    });
    return recountEntry(tx, entryId);
  });
}

/** Remove a person's reaction from an entry (idempotent); returns the fresh totals. */
export function clearEntryReaction(entryId: string, userId: string): Promise<EntryReactionTotals> {
  return prisma.$transaction(async (tx) => {
    await lockEntry(tx, entryId);
    await tx.ugcReaction.deleteMany({ where: { entryId, userId } });
    return recountEntry(tx, entryId);
  });
}

/** One person's reaction to an entry, or null. */
export function findEntryReaction(entryId: string, userId: string) {
  return prisma.ugcReaction.findUnique({ where: { entryId_userId: { entryId, userId } } });
}

/** A viewer's own reactions across a page of entries → `{ entryId: value }`. */
export async function myEntryReactionsFor(
  entryIds: string[],
  userId: string,
): Promise<Map<string, number>> {
  if (entryIds.length === 0) return new Map();
  const rows = await prisma.ugcReaction.findMany({
    where: { entryId: { in: entryIds }, userId },
    select: { entryId: true, value: true },
  });
  const out = new Map<string, number>();
  for (const row of rows) if (row.entryId) out.set(row.entryId, row.value);
  return out;
}

/**
 * The summed reaction totals per translation GROUP — T44.1c's rule, applied to
 * reactions rather than restated for them.
 *
 * Grouped by organisation as well, for the reason `groupViewTotals` records: an
 * aggregate that silently crosses tenants is one number, slightly too large,
 * with nothing about it to say so.
 */
export async function groupReactionTotals(
  keys: readonly { translationGroupId: string; organizationId: string }[],
): Promise<Map<string, EntryReactionTotals>> {
  if (keys.length === 0) return new Map();
  const groupIds = [...new Set(keys.map((k) => k.translationGroupId))];
  const rows = await prisma.$queryRaw<
    { groupId: string; orgId: string; likeCount: number; dislikeCount: number }[]
  >(Prisma.sql`
    SELECT translation_group_id AS "groupId",
           organization_id AS "orgId",
           COALESCE(SUM(like_count), 0)::int AS "likeCount",
           COALESCE(SUM(dislike_count), 0)::int AS "dislikeCount"
    FROM entries
    WHERE translation_group_id IN (${Prisma.join(groupIds)})
      AND deleted_at IS NULL
    GROUP BY translation_group_id, organization_id
  `);
  const byPair = new Map(
    rows.map((row) => [
      `${row.groupId}:${row.orgId}`,
      { likeCount: row.likeCount, dislikeCount: row.dislikeCount },
    ]),
  );
  const out = new Map<string, EntryReactionTotals>();
  for (const key of keys) {
    const totals = byPair.get(`${key.translationGroupId}:${key.organizationId}`);
    if (totals) out.set(key.translationGroupId, totals);
  }
  return out;
}
