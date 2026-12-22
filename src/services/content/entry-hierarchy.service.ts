import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { findEntryInOrganization } from "../../repositories/content/entry.repository.js";
import type { AdminAccess } from "../authz/admin-access.js";
import {
  defaultHierarchyConfig,
  readContentTypeConfig,
  type HierarchyTypeConfig,
} from "../../models/content/content-relations.config.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { recordPathMoves } from "../seo/entry-redirect.service.js";
import { normalisePath } from "../seo/url-path.js";

/**
 * The parent edge, its integrity guards, and the materialised path they
 * maintain (M44 T44.5).
 *
 * ## Why the path exists at all
 *
 * With it, "every ancestor of X" is a primary-key lookup over ids the row is
 * already carrying — no query against the tree — and "every descendant of X" is
 * one indexed prefix scan whatever the depth. Without it both are recursive
 * walks, on a read path that renders a breadcrumb on every page.
 *
 * The price is that a MOVE rewrites the subtree. That is one statement over an
 * indexed range, and it is the right trade for a structure read far more often
 * than it is rearranged.
 *
 * ## Why the cycle check is free
 *
 * Because the path is there. A cycle is exactly "the proposed parent is at or
 * below me", which is `parent.path` starting with `my.path` — a string prefix
 * test, at any chain length, with no walk and no depth limit needed to bound
 * it. The naive implementation checks `A → B → A` and passes; this one cannot
 * distinguish a two-node cycle from a two-hundred-node one, which is the point.
 */

/** `/id/id/id/` — root first, ending in the row's own id. */
export function pathFor(parentPath: string | null, id: string): string {
  return `${parentPath ?? "/"}${id}/`;
}

/** The ancestor ids in a path, root first, EXCLUDING the row's own id. */
export function ancestorIdsIn(path: string, selfId: string): string[] {
  return path.split("/").filter((segment) => segment && segment !== selfId);
}

/** The hierarchy settings for a content type, defaulting to flat. */
export function hierarchyConfigFor(config: unknown): HierarchyTypeConfig {
  return readContentTypeConfig(config).hierarchy ?? defaultHierarchyConfig();
}

/** The hierarchy settings for a content type, by id. */
export async function hierarchyFor(contentTypeId: string): Promise<HierarchyTypeConfig> {
  const type = await findContentTypeById(contentTypeId);
  return type ? hierarchyConfigFor(type.config) : defaultHierarchyConfig();
}

export interface HierarchyNode {
  id: string;
  contentTypeId: string;
  locale: string;
  parentId: string | null;
  path: string;
  depth: number;
  /**
   * Carried so `assertPlaceable` can compare it (#1010). Content types are
   * GLOBAL in this system, so type and locale agreeing says nothing at all
   * about the two rows belonging to the same tenant.
   */
  organizationId: string;
}

async function loadNode(
  client: Pick<Prisma.TransactionClient, "entry">,
  id: string,
): Promise<HierarchyNode> {
  const row = await client.entry.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      contentTypeId: true,
      locale: true,
      parentId: true,
      path: true,
      depth: true,
      organizationId: true,
    },
  });
  if (!row) throw new NotFoundError({ messageKey: "entry.not_found" });
  return row;
}

/**
 * Refuse a parent assignment that must not happen, and return the parent's
 * node when it may.
 *
 * Every refusal here is a WRITE-time one. A consistency job that found cycles
 * afterwards would be finding them in a tree somebody has already been served
 * from.
 */
async function assertPlaceable(
  client: Pick<Prisma.TransactionClient, "entry">,
  child: HierarchyNode,
  parentId: string,
  config: HierarchyTypeConfig,
  access: AdminAccess,
): Promise<HierarchyNode> {
  if (parentId === child.id) {
    throw new BadRequestError({ messageKey: "entry.parent_is_self" });
  }
  const parent = await loadNode(client, parentId);

  if (parent.contentTypeId !== child.contentTypeId) {
    throw new BadRequestError({ messageKey: "entry.parent_wrong_type" });
  }
  if (parent.locale !== child.locale) {
    throw new BadRequestError({ messageKey: "entry.parent_wrong_locale" });
  }
  // A parent id is a SECOND entry the caller named, and it is owed the same
  // narrowing the first one gets (#1010). Out of the caller's reach it answers
  // 404 and says nothing else — a 400 explaining that it belongs to somebody
  // else would confirm the id exists, which is the thing the T33.3b rule is
  // about.
  if (access.orgScope !== "all_orgs" && parent.organizationId !== access.organizationId) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  // And the invariant, for the caller who legitimately sees both: an entry must
  // not hang from another tenant's node whoever is asking. The splice is not
  // the end of it — every LATER subtree move by the new parent's owner is a
  // single `UPDATE … WHERE path LIKE`, correctly written and correctly counted,
  // which now drags the foreign row with it. That next action looks entirely
  // ordinary: they moved their own page, and the answer said two rows moved.
  if (parent.organizationId !== child.organizationId) {
    throw new BadRequestError({ messageKey: "entry.parent_wrong_organization" });
  }
  // The cycle test, at any chain length: a proposed parent that sits at or
  // below this entry would close a loop. `child.path` ends in `/`, so this
  // cannot match a sibling whose id merely starts with the same characters.
  if (parent.path.startsWith(child.path)) {
    throw new BadRequestError({ messageKey: "entry.parent_would_cycle" });
  }

  // The child's own subtree comes with it, so the depth that matters is the
  // deepest descendant's, not the child's.
  const deepest = await deepestDescendantDepth(client, child);
  const movedBy = parent.depth + 1 - child.depth;
  if (deepest + movedBy + 1 > config.maxDepth) {
    throw new BadRequestError({
      messageKey: "entry.hierarchy_too_deep",
      params: { max: config.maxDepth },
    });
  }
  return parent;
}

async function deepestDescendantDepth(
  client: Pick<Prisma.TransactionClient, "entry">,
  node: HierarchyNode,
): Promise<number> {
  const deepest = await client.entry.findFirst({
    where: { path: { startsWith: node.path }, deletedAt: null },
    orderBy: { depth: "desc" },
    select: { depth: true },
  });
  return deepest?.depth ?? node.depth;
}

export interface MoveResult {
  /** Rows whose path changed — the entry and every descendant. */
  moved: number;
  path: string;
  depth: number;
  /** Redirects written for descendants whose composed URL changed (T44.5b AC4). */
  redirects: number;
}

/**
 * The public URL of an entry whose type composes from the chain (T44.5b).
 *
 * `/hub/section/piece` — every published ancestor's slug, then the entry's own.
 * A type that does NOT opt in keeps `/{slug}`, which is what
 * `entry-redirect.service.ts` and the sitemap already agree on.
 */
export function composedPath(ancestorSlugs: readonly string[], slug: string): string {
  return normalisePath(`/${[...ancestorSlugs, slug].join("/")}`) ?? `/${slug}`;
}

interface PathRow {
  id: string;
  slug: string;
  path: string;
  status: string;
}

/**
 * The composed URLs of a subtree, before and after a move.
 *
 * ## Why this computes paths and does not write redirects
 *
 * D47.3 put the descendant-redirect behaviour in M47's
 * `entry-redirect.service.ts` and left the TRIGGER here. So this works out
 * which URLs changed and hands the list to `recordPathMoves`, which collapses
 * chains, deletes shadowing rules and refuses loops exactly as it does for a
 * slug change. M44 does not get to write redirects its own way, and M47 does
 * not have to know what a composed URL is.
 *
 * Only PUBLISHED rows contribute: a draft has no accumulated links, and a
 * redirect from a path nobody could reach is a row an operator learns to
 * distrust the table for.
 */
async function composedMovesFor(
  tx: Pick<Prisma.TransactionClient, "entry">,
  oldPrefix: string,
  newPrefix: string,
): Promise<{ from: string; to: string }[]> {
  const renamed = (path: string): string => `${newPrefix}${path.slice(oldPrefix.length)}`;

  const rows = await tx.entry.findMany({
    where: { path: { startsWith: oldPrefix }, deletedAt: null, status: "PUBLISHED" },
    select: { id: true, slug: true, path: true, status: true },
  });
  if (rows.length === 0) return [];

  // Every id mentioned by any of these paths, old or new, resolved once.
  const wanted = new Set<string>();
  for (const row of rows) {
    for (const id of row.path.split("/")) if (id) wanted.add(id);
    for (const id of renamed(row.path).split("/")) if (id) wanted.add(id);
  }
  const known = await tx.entry.findMany({
    where: { id: { in: [...wanted] }, deletedAt: null },
    select: { id: true, slug: true },
  });
  const slugById = new Map(known.map((row) => [row.id, row.slug]));

  const slugsFor = (path: string, selfId: string): string[] =>
    ancestorIdsIn(path, selfId).flatMap((id) => {
      const slug = slugById.get(id);
      return slug ? [slug] : [];
    });

  return rows.flatMap((row: PathRow) => {
    const from = composedPath(slugsFor(row.path, row.id), row.slug);
    const to = composedPath(slugsFor(renamed(row.path), row.id), row.slug);
    return from === to ? [] : [{ from, to }];
  });
}

/**
 * Set (or clear) an entry's parent, moving its whole subtree with it.
 *
 * The subtree rewrite is ONE statement — `replace(path, oldPrefix, newPrefix)`
 * over the indexed prefix range — rather than one update per descendant. AC2
 * says "in one operation" and this is what makes that assertable by query
 * count rather than by hope.
 *
 * The write alone. What it makes stale is dropped by `setEntryParent`
 * (`entry-move.service.ts`), which is what a caller uses: the page service
 * reads this file for its breadcrumbs, so the busts cannot be imported here.
 */
export async function placeEntryInTree(
  entryId: string,
  parentId: string | null,
  access: AdminAccess,
): Promise<MoveResult> {
  // The CHILD is narrowed by the caller, through the resolver the duplicate
  // route already uses; the PARENT is refused by the organisation comparison in
  // `assertPlaceable`, because a parent id is a second entry the caller named
  // and it is owed the same narrowing the first one gets.
  if (!(await findEntryInOrganization(entryId, access))) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  const config = await hierarchyFor((await loadNode(prisma, entryId)).contentTypeId);
  if (!config.enabled) {
    throw new BadRequestError({ messageKey: "entry.hierarchy_not_enabled" });
  }

  return prisma.$transaction(async (tx) => {
    const child = await loadNode(tx, entryId);
    const parent = parentId ? await assertPlaceable(tx, child, parentId, config, access) : null;

    const oldPath = child.path || pathFor(null, child.id);
    const newPath = pathFor(parent ? parent.path : null, child.id);
    const newDepth = parent ? parent.depth + 1 : 0;
    if (oldPath === newPath && child.parentId === parentId) {
      return { moved: 0, path: newPath, depth: child.depth, redirects: 0 };
    }

    // Worked out BEFORE the paths change, because the "from" side is the URL
    // the subtree is leaving. A composed URL that moved without a redirect is
    // exactly the failure D47.3 ordered these two milestones to prevent.
    const moves = config.composedUrls ? await composedMovesFor(tx, oldPath, newPath) : [];

    await tx.entry.update({
      where: { id: child.id },
      data: { parentId, path: newPath, depth: newDepth },
    });

    // The subtree, in one statement. `depth` shifts by the same amount for
    // every descendant, which is why it needs no per-row arithmetic either.
    const shift = newDepth - child.depth;
    // `substring(text, start)` — the POSITIONAL form, with the offset cast
    // explicitly. `substring(text FROM x)` is ambiguous: given a text-typed
    // parameter Postgres reads it as the SQL regex form and extracts a match
    // instead of a suffix, which silently produces a path made of whatever
    // digits happened to appear in a cuid. That is a corruption with no error,
    // so the cast is not decoration.
    const moved = await tx.$executeRaw(Prisma.sql`
      UPDATE entries
      SET path = ${newPath} || substring(path, ${oldPath.length + 1}::int),
          depth = depth + ${shift}
      WHERE path LIKE ${`${oldPath}%`} AND id <> ${child.id} AND deleted_at IS NULL
    `);
    // Handed to M47's machinery rather than written here (D47.3): it collapses
    // chains, deletes rules that would shadow the new path and refuses loops,
    // and a second implementation would agree with it only until it did not.
    const redirects = moves.length > 0 ? await recordPathMoves(tx, moves) : 0;
    return { moved: moved + 1, path: newPath, depth: newDepth, redirects };
  });
}

/**
 * The ancestors of an entry, root first — ONE indexed query (T44.5b AC1).
 *
 * Not a walk: the ids are already in the path, so this is a primary-key lookup
 * over a handful of them, reordered to match the chain.
 */
export async function ancestorsOf(entryId: string): Promise<HierarchyNode[]> {
  const node = await loadNode(prisma, entryId);
  const ids = ancestorIdsIn(node.path, node.id);
  if (ids.length === 0) return [];
  const rows = await prisma.entry.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: {
      id: true,
      contentTypeId: true,
      locale: true,
      parentId: true,
      path: true,
      depth: true,
      organizationId: true,
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

/** The descendants of an entry — ONE indexed prefix scan, at any depth. */
export async function descendantsOf(entryId: string): Promise<HierarchyNode[]> {
  const node = await loadNode(prisma, entryId);
  return prisma.entry.findMany({
    where: { path: { startsWith: node.path }, id: { not: node.id }, deletedAt: null },
    orderBy: [{ depth: "asc" }, { sortOrder: "asc" }, { id: "asc" }],
    select: {
      id: true,
      contentTypeId: true,
      locale: true,
      parentId: true,
      path: true,
      depth: true,
      organizationId: true,
    },
  });
}

export interface ReparentResult {
  /** How many children were lifted to the grandparent. */
  reparented: number;
  /** How many rows below them had their path rewritten. */
  pathsRewritten: number;
  /** The redirects written for the addresses the lift changed (F-385). */
  redirects?: number;
  /** Every live row that was below the node, so the caller can refresh their pages (F-385). */
  affectedIds?: string[];
}

/**
 * Lift a node's children to its grandparent, before the node itself goes
 * (D44.2).
 *
 * ## Why this rule and not the other two
 *
 * Refusing means an operator with a deep tree cannot delete anything without
 * hand-moving every descendant first, which is how people start deleting from
 * the bottom and lose track. Cascading is worse: one confirm destroys an
 * arbitrary amount of work, and a tree is exactly the shape where "how much" is
 * invisible at the moment of deciding.
 *
 * Reparenting loses only the node that was asked for. A ROOT's children become
 * roots. The count comes back so the caller can put it in the response and in
 * the audit row — an operator who did not expect to restructure the tree finds
 * out from the response rather than from the site.
 */
export async function reparentChildrenToGrandparent(entryId: string): Promise<ReparentResult> {
  return prisma.$transaction(async (tx) => {
    const node = await loadNode(tx, entryId);
    const children = await tx.entry.findMany({
      where: { parentId: node.id, deletedAt: null },
      select: { id: true, path: true, depth: true },
    });
    if (children.length === 0) return { reparented: 0, pathsRewritten: 0 };

    const grandparentPath = node.path.slice(0, node.path.length - `${node.id}/`.length) || "/";
    // The children take the DELETED node's place, so they take its depth. A
    // root's children therefore become roots at depth 0 rather than sitting at
    // depth 1 under nothing.
    const childDepth = node.depth;
    const config = await hierarchyFor(node.contentTypeId);

    let pathsRewritten = 0;
    const moves: { from: string; to: string }[] = [];
    const affected = await tx.entry.findMany({
      where: { path: { startsWith: node.path }, id: { not: node.id }, deletedAt: null },
      select: { id: true },
    });
    for (const child of children) {
      const newPath = `${grandparentPath}${child.id}/`;
      const shift = childDepth - child.depth;
      // Worked out BEFORE the paths change, as a move does: the address the child's subtree is
      // leaving no longer carries the deleted node's name, and a link to it must still land (F-385).
      if (config.composedUrls) moves.push(...(await composedMovesFor(tx, child.path, newPath)));
      await tx.entry.update({
        where: { id: child.id },
        data: { parentId: node.parentId, path: newPath, depth: childDepth },
      });
      // Each child's own subtree, one statement per child rather than one per
      // node — which is what AC9 asks to be measurable. See the note in
      // `setEntryParent` on why the offset is cast.
      pathsRewritten += await tx.$executeRaw(Prisma.sql`
        UPDATE entries
        SET path = ${newPath} || substring(path, ${child.path.length + 1}::int),
            depth = depth + ${shift}
        WHERE path LIKE ${`${child.path}%`} AND id <> ${child.id} AND deleted_at IS NULL
      `);
    }
    const redirects = moves.length > 0 ? await recordPathMoves(tx, moves) : 0;
    return {
      reparented: children.length,
      pathsRewritten,
      redirects,
      affectedIds: affected.map((row) => row.id),
    };
  });
}

/**
 * The sister of an entry's parent in another locale (T44.5c AC3/AC4).
 *
 * ## What happens when there is no sister
 *
 * The chain STOPS, and the caller is told by getting a shorter trail rather
 * than a wrong one. It does not cross locales to borrow the parent's English
 * row: a breadcrumb that mixed languages would be a worse answer than a short
 * one, and a half-translated tree is the normal state of a multilingual site
 * rather than an edge case.
 */
export async function parentInLocale(
  entryId: string,
  locale: string,
): Promise<HierarchyNode | null> {
  const node = await loadNode(prisma, entryId);
  if (!node.parentId) return null;
  const parent = await prisma.entry.findFirst({
    where: { id: node.parentId, deletedAt: null },
    select: { translationGroupId: true, locale: true },
  });
  if (!parent) return null;
  if (parent.locale === locale) return loadNode(prisma, node.parentId);

  const sister = await prisma.entry.findFirst({
    where: { translationGroupId: parent.translationGroupId, locale, deletedAt: null },
    select: {
      id: true,
      contentTypeId: true,
      locale: true,
      parentId: true,
      path: true,
      depth: true,
      organizationId: true,
    },
  });
  return sister ?? null;
}
