import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";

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
  entry: {
    id: string;
    title: string;
    slug: string;
    data: unknown;
    publishedAt: Date | null;
    contentType: { key: string };
  };
}

/** The entitlement column as the saved-list query names it (`entitlementSql`'s second argument). */
export const SAVED_ENTRY_ENTITLEMENT_COLUMN = Prisma.raw(`e."requires_entitlement"`);

/**
 * What a saved article must still be to be listed: the public reader's own
 * predicate (F-055). Raw SQL over `entries`, joined, so the page and its total
 * count the same rows.
 */
function readableSavedSql(userId: string, entitlement: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    ur.user_id = ${userId}
    AND ur.target_type = ${FAVOURITE.targetType}
    AND ur.type = ${FAVOURITE.type}
    AND e.deleted_at IS NULL
    AND e.status = 'PUBLISHED'
    AND cardinality(e.visible_to_role_ids) = 0
    AND e.is_template = false
    AND ${entitlement}`;
}

/**
 * The saved list, newest first, with each entry resolved.
 *
 * 🔒 Only what the person may still read (F-055). A save is kept when the
 * entry is unpublished, restricted to a role or put behind a membership, and
 * the list used to answer its CURRENT title and slug regardless: an editor's
 * rename of a withdrawn article reached everybody who had saved it. The edge is
 * kept — publishing it again brings the row back — and the list filters by the
 * same predicate the public list applies: published, not restricted to a role,
 * not a template, and the reader's entitlement (`entitlement`, the caller's
 * `entitlementSql`; the date rules are the caller's, on the rows returned).
 */
export async function listSavedArticles(
  userId: string,
  entitlement: Prisma.Sql,
  opts: { skip?: number; take?: number } = {},
): Promise<SavedArticleRow[]> {
  // `ur.id` after `created_at` because this read is PAGED (#531 AC9, via #922)
  // and `created_at` alone is not a total order.
  const relations = await prisma.$queryRaw<{ targetId: string; createdAt: Date }[]>(Prisma.sql`
    SELECT ur.target_id AS "targetId", ur.created_at AS "createdAt"
    FROM user_relations ur JOIN entries e ON e.id = ur.target_id
    WHERE ${readableSavedSql(userId, entitlement)}
    ORDER BY ur.created_at DESC, ur.id DESC
    LIMIT ${opts.take ?? 20} OFFSET ${opts.skip ?? 0}
  `);
  if (relations.length === 0) return [];

  const entries = await prisma.entry.findMany({
    where: { id: { in: relations.map((r) => r.targetId) }, deletedAt: null },
    select: {
      id: true,
      title: true,
      slug: true,
      data: true,
      publishedAt: true,
      contentType: { select: { key: true } },
    },
  });
  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  return relations.flatMap((relation) => {
    const entry = byId.get(relation.targetId);
    if (!entry) return [];
    return [{ entryId: relation.targetId, createdAt: relation.createdAt, entry }];
  });
}

/** How many saved articles the person may still read (F-055): the list's own predicate. */
export async function countSavedArticles(userId: string, entitlement: Prisma.Sql): Promise<number> {
  const [row] = await prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
    SELECT COUNT(*)::int AS count
    FROM user_relations ur JOIN entries e ON e.id = ur.target_id
    WHERE ${readableSavedSql(userId, entitlement)}
  `);
  return row?.count ?? 0;
}
