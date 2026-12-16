import { prisma } from "../../database/prisma.js";

/**
 * A user's saved articles (M22 T22.5), served from `user_relations` since
 * M44 T44.3b.
 *
 * The functions keep their names and their shapes because the ENDPOINTS keep
 * theirs — `/me/saved-articles` is a contract the storefront already calls, and
 * generalising the storage was never a reason to move it. What changed is one
 * layer down: there is no `saved_articles` table any more, and a save is a
 * `favourite` relation to a target of type `entry`.
 *
 * The file stays where it is rather than moving beside `user-relation.service`
 * for the same reason: this is the M22 dashboard's view of the data, and the
 * general edge has its own module.
 */

const FAVOURITE = { targetType: "entry", type: "favourite" } as const;

/** Idempotent save — a second save of the same (user, entry) is a no-op. */
export function saveArticle(userId: string, entryId: string) {
  return prisma.userRelation.upsert({
    where: {
      userId_targetType_targetId_type: { userId, targetId: entryId, ...FAVOURITE },
    },
    create: { userId, targetId: entryId, ...FAVOURITE },
    // Empty, so re-saving does not move the timestamp and reorder somebody's
    // "recently saved" list under them.
    update: {},
  });
}

export function removeSavedArticle(userId: string, entryId: string) {
  return prisma.userRelation.deleteMany({ where: { userId, targetId: entryId, ...FAVOURITE } });
}

export interface SavedArticleRow {
  entryId: string;
  createdAt: Date;
  entry: { id: string; title: string; slug: string; contentType: { key: string } };
}

/**
 * The saved list, newest first, with each entry resolved.
 *
 * Two queries rather than a join, because the edge is polymorphic and Prisma
 * has no relation to follow. The second is a primary-key lookup over one page's
 * worth of ids, which is the cheapest shape a batch can take — and a deleted
 * entry simply drops out rather than appearing as a row with no title.
 */
export async function listSavedArticles(
  userId: string,
  opts: { skip?: number; take?: number } = {},
): Promise<SavedArticleRow[]> {
  const relations = await prisma.userRelation.findMany({
    where: { userId, ...FAVOURITE },
    // `id` after `createdAt` because this read became PAGED (#531 AC9, via
    // #922) and `createdAt` alone is not a total order: two saves in the same
    // millisecond leave Postgres free to order them either way, and a page
    // boundary falling between them shows one article twice and the other
    // never. Nothing is destroyed here — the cost is a silently wrong page,
    // which is #697's shape without its severity.
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: opts.skip ?? 0,
    take: opts.take ?? 20,
    select: { targetId: true, createdAt: true },
  });
  if (relations.length === 0) return [];

  const entries = await prisma.entry.findMany({
    where: { id: { in: relations.map((r) => r.targetId) }, deletedAt: null },
    select: { id: true, title: true, slug: true, contentType: { select: { key: true } } },
  });
  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  return relations.flatMap((relation) => {
    const entry = byId.get(relation.targetId);
    if (!entry) return [];
    return [{ entryId: relation.targetId, createdAt: relation.createdAt, entry }];
  });
}

export function countSavedArticles(userId: string): Promise<number> {
  return prisma.userRelation.count({ where: { userId, ...FAVOURITE } });
}
