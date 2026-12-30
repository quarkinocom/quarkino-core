import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { LISTED_ENTRY_SELECT, type ListedEntryRow } from "../../modules/content/public/readers.js";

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
  entry: ListedEntryRow & { title: string };
}

/**
 * What a saved article must still be to be listed: the public reader's own
 * predicate (F-055). Raw SQL over `entries`, joined, so the page and its total
 * count the same rows, and the filter by content type is here for the same reason.
 */
function readableSavedSql(
  userId: string,
  readable: Prisma.Sql,
  typeKey: string | undefined,
): Prisma.Sql {
  const ofType = typeKey
    ? Prisma.sql`AND e.content_type_id = (SELECT ct.id FROM content_types ct WHERE ct.key = ${typeKey})`
    : Prisma.empty;
  return Prisma.sql`
    ur.user_id = ${userId}
    AND ur.target_type = ${FAVOURITE.targetType}
    AND ur.type = ${FAVOURITE.type}
    AND e.deleted_at IS NULL
    AND e.status = 'PUBLISHED'
    AND cardinality(e.visible_to_role_ids) = 0
    AND e.is_template = false
    AND ${readable}
    ${ofType}`;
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
 * not a template, and the reader's gate (`readable`, `EntryReaderGate.sql`: the
 * entitlement and the date rules, so a page and the count agree, #265).
 */
export async function listSavedArticles(
  userId: string,
  readable: Prisma.Sql,
  opts: { skip?: number; take?: number; typeKey?: string | undefined } = {},
): Promise<SavedArticleRow[]> {
  // `ur.id` after `created_at` because this read is PAGED (#531 AC9, via #922)
  // and `created_at` alone is not a total order.
  const relations = await prisma.$queryRaw<{ targetId: string; createdAt: Date }[]>(Prisma.sql`
    SELECT ur.target_id AS "targetId", ur.created_at AS "createdAt"
    FROM user_relations ur JOIN entries e ON e.id = ur.target_id
    WHERE ${readableSavedSql(userId, readable, opts.typeKey)}
    ORDER BY ur.created_at DESC, ur.id DESC
    LIMIT ${opts.take ?? 20} OFFSET ${opts.skip ?? 0}
  `);
  if (relations.length === 0) return [];

  const entries = await prisma.entry.findMany({
    where: { id: { in: relations.map((r) => r.targetId) }, deletedAt: null },
    select: { ...LISTED_ENTRY_SELECT, title: true },
  });
  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  return relations.flatMap((relation) => {
    const entry = byId.get(relation.targetId);
    if (!entry) return [];
    return [{ entryId: relation.targetId, createdAt: relation.createdAt, entry }];
  });
}

/** How many saved articles the person may still read (F-055): the list's own predicate. */
export async function countSavedArticles(
  userId: string,
  readable: Prisma.Sql,
  typeKey?: string,
): Promise<number> {
  const [row] = await prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
    SELECT COUNT(*)::int AS count
    FROM user_relations ur JOIN entries e ON e.id = ur.target_id
    WHERE ${readableSavedSql(userId, readable, typeKey)}
  `);
  return row?.count ?? 0;
}

/**
 * The same count for each content type that has any, in one statement: each is
 * the `total` the list answers for that type, and together they are the count.
 */
export async function countSavedArticlesByType(
  userId: string,
  readable: Prisma.Sql,
): Promise<{ typeKey: string; count: number }[]> {
  return prisma.$queryRaw<{ typeKey: string; count: number }[]>(Prisma.sql`
    SELECT ct.key AS "typeKey", COUNT(*)::int AS count
    FROM user_relations ur JOIN entries e ON e.id = ur.target_id
    JOIN content_types ct ON ct.id = e.content_type_id
    WHERE ${readableSavedSql(userId, readable, undefined)}
    GROUP BY ct.key
    ORDER BY ct.key
  `);
}
