import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";

/**
 * A person's typed edges to things — favourites, follows, watches
 * (M44 T44.3a).
 *
 * ## Both vocabularies are closed, and code owns them
 *
 * `type` and `targetType` are strings in the database and enumerations here.
 * That is deliberate on both counts: a Postgres enum would make adding a verb a
 * migration, which is the friction this table exists to remove, while an open
 * string column would let a client invent `"favorite"` beside `"favourite"` and
 * split every count in the system in half.
 *
 * So the column is free-form and the WRITE is not. A relation whose type or
 * target type is not declared here is refused before it reaches the database.
 */

/** The verbs. Adding one is a line here, never a migration. */
export const RELATION_TYPES = ["favourite", "follow", "watch"] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

/**
 * The kinds of thing a relation may point at.
 *
 * One today. It is a list rather than a constant because the whole argument for
 * this table is that the second one costs nothing — and because a declared set
 * is what makes "a relation cannot point at an arbitrary table" enforceable
 * (AC3) rather than merely intended.
 */
export const RELATION_TARGETS = ["entry"] as const;
export type RelationTarget = (typeof RELATION_TARGETS)[number];

export function isRelationType(value: string): value is RelationType {
  return (RELATION_TYPES as readonly string[]).includes(value);
}

export function isRelationTarget(value: string): value is RelationTarget {
  return (RELATION_TARGETS as readonly string[]).includes(value);
}

export interface RelationRef {
  targetType: string;
  targetId: string;
  type: string;
}

function assertDeclared(ref: RelationRef): void {
  if (!isRelationType(ref.type)) {
    throw new BadRequestError({
      messageKey: "content.relation_type_unknown",
      params: { type: ref.type },
    });
  }
  if (!isRelationTarget(ref.targetType)) {
    throw new BadRequestError({
      messageKey: "content.relation_target_unknown",
      params: { targetType: ref.targetType },
    });
  }
}

/**
 * Confirm the target exists before an edge points at it.
 *
 * The database cannot do this for a polymorphic column, so it is done here —
 * and it is worth being explicit that this is a DIFFERENT guarantee from AC6's
 * cleanup. This stops an edge being created against nothing; the delete trigger
 * stops one surviving its target. A polymorphic table needs both, and having
 * only one of them is the shape that looks safe.
 */
async function assertTargetExists(ref: RelationRef): Promise<void> {
  if (ref.targetType === "entry") {
    const entry = await prisma.entry.findFirst({
      where: { id: ref.targetId, deletedAt: null },
      select: { id: true },
    });
    if (!entry) throw new NotFoundError({ messageKey: "content.not_found" });
  }
}

/** Create the edge, or leave the one that is already there. Idempotent (AC2). */
export async function addRelation(userId: string, ref: RelationRef): Promise<void> {
  assertDeclared(ref);
  await assertTargetExists(ref);
  await prisma.userRelation.upsert({
    where: {
      userId_targetType_targetId_type: {
        userId,
        targetType: ref.targetType,
        targetId: ref.targetId,
        type: ref.type,
      },
    },
    create: { userId, targetType: ref.targetType, targetId: ref.targetId, type: ref.type },
    // Deliberately empty: re-favouriting should not move the timestamp, or a
    // "recently saved" list would reorder itself every time somebody
    // double-clicked.
    update: {},
  });
}

/** Remove the edge. Idempotent — removing what is not there is not an error. */
export async function removeRelation(userId: string, ref: RelationRef): Promise<void> {
  assertDeclared(ref);
  await prisma.userRelation.deleteMany({
    where: { userId, targetType: ref.targetType, targetId: ref.targetId, type: ref.type },
  });
}

export interface RelationRow {
  targetType: string;
  targetId: string;
  type: string;
  createdAt: Date;
}

/** One person's relations of a kind, newest first. Served by the `(user, type, created)` index. */
export function listRelations(userId: string, type: RelationType): Promise<RelationRow[]> {
  return prisma.userRelation.findMany({
    where: { userId, type },
    orderBy: { createdAt: "desc" },
    select: { targetType: true, targetId: true, type: true, createdAt: true },
  });
}

/** How many relations of a kind this person holds. */
export function countRelations(userId: string, type: RelationType): Promise<number> {
  return prisma.userRelation.count({ where: { userId, type } });
}

/** Whether this person holds these relations — for a page of targets, in one query. */
export async function heldRelations(
  userId: string,
  type: RelationType,
  targetType: RelationTarget,
  targetIds: string[],
): Promise<Set<string>> {
  if (targetIds.length === 0) return new Set();
  const rows = await prisma.userRelation.findMany({
    where: { userId, type, targetType, targetId: { in: targetIds } },
    select: { targetId: true },
  });
  return new Set(rows.map((row) => row.targetId));
}

/**
 * How many people hold this relation, per translation GROUP (T44.1c's rule).
 *
 * Batched over a page, and the join is what applies the sister rule: a
 * favourite is counted against the piece, not against the locale row somebody
 * happened to be reading when they saved it.
 *
 * The ORGANISATION is in the group key too. A polymorphic edge is the easiest
 * place in the system to lose a scope predicate — the target model varies, so
 * the read does not look like a scoped read — and an aggregate that crossed
 * tenants here would be a favourite count nobody could reconcile with the list
 * it describes.
 */
export async function groupRelationTotals(
  type: RelationType,
  keys: readonly { translationGroupId: string; organizationId: string }[],
): Promise<Map<string, number>> {
  if (keys.length === 0) return new Map();
  const groupIds = [...new Set(keys.map((k) => k.translationGroupId))];
  const rows = await prisma.$queryRaw<{ groupId: string; orgId: string; total: number }[]>(
    Prisma.sql`
    SELECT e.translation_group_id AS "groupId",
           e.organization_id AS "orgId",
           COUNT(*)::int AS total
    FROM user_relations r
    JOIN entries e ON e.id = r.target_id
    WHERE r.target_type = 'entry'
      AND r.type = ${type}
      AND e.translation_group_id IN (${Prisma.join(groupIds)})
      AND e.deleted_at IS NULL
    GROUP BY e.translation_group_id, e.organization_id
  `,
  );
  const byPair = new Map(rows.map((row) => [`${row.groupId}:${row.orgId}`, row.total]));
  const out = new Map<string, number>();
  for (const key of keys) {
    const total = byPair.get(`${key.translationGroupId}:${key.organizationId}`);
    if (total !== undefined) out.set(key.translationGroupId, total);
  }
  return out;
}

/** How many people hold this relation against each of these entries, in one query. */
export async function relationTotalsForEntries(
  type: RelationType,
  entryIds: string[],
): Promise<Map<string, number>> {
  if (entryIds.length === 0) return new Map();
  const rows = await prisma.userRelation.groupBy({
    by: ["targetId"],
    where: { type, targetType: "entry", targetId: { in: entryIds } },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.targetId, row._count._all]));
}
