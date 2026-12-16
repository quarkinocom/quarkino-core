import { BadRequestError } from "../../utils/app-error.js";

/**
 * The arithmetic of a materialized-path tree — once, for every tree that has
 * one (M54 T54.3).
 *
 * ## What this is, and what it deliberately is not
 *
 * M54 needed a second hierarchy (geography), and every rule it needs already
 * existed and was tested inside `services/taxonomy/`. The task's own acceptance
 * criterion asks for **one implementation**, and its stated risk is that the
 * shared-abstraction move goes too far: a generic "tree service" that both
 * taxonomy and geography must bend to is worse than geography simply calling
 * taxonomy's helpers.
 *
 * So this module is the narrowest thing that satisfies it. Everything here is
 * **pure** — strings and numbers in, strings and numbers out. There is no
 * repository, no Prisma delegate, no interface for a caller to implement, and
 * no generic parameterised over a model. What moved is exactly the part that
 * can silently disagree between two copies: the prefix arithmetic, the depth
 * arithmetic, and the path rewrite a subtree move performs.
 *
 * What did NOT move, and should not:
 *
 *  - **The writes.** {@link reparentWrites} computes what a move must write and
 *    returns it; each repository applies its own rows in its own transaction.
 *    That is five lines per caller and keeps Prisma out of here entirely. A
 *    shared function taking a delegate would be the generic tree service the
 *    risk names.
 *  - **Domain rules.** A term's parent must be in the same taxonomy; a
 *    division's child must be at a deeper level. Those belong to their domains
 *    and have nothing in common but the word "parent".
 *  - **The limits and the messages.** Each tree declares its own maximum depth
 *    and its own message key, because "too deep" means a different thing and is
 *    read by a different person in each.
 *
 * ## The path convention, stated once
 *
 * `path` is `/<ancestorId>/<ancestorId>/…/` and **excludes the row's own id**;
 * `depth` is 0 at a root. That is `Term`'s convention since M11 and it is now
 * the convention, because every function here assumes it and both trees pass
 * through these functions.
 *
 * The reason the own-id exclusion matters: a node's descendants are exactly the
 * rows whose path starts with `<node.path><node.id>/`, which is one indexed
 * prefix scan. Including the own id would make a node's own path match that
 * prefix and every subtree read would return the node itself.
 *
 * ## Not every hierarchy in this repository is one of these
 *
 * `Label` is a parent/child tree with **no** `path` column: it walks parents one
 * query at a time and has no cycle check at all. It is deliberately not a caller
 * here — bringing it in needs a migration and a backfill, which is its own task,
 * not a side effect of M54. `test/unit/tree-rules-shared.test.ts` records that
 * exclusion so it reads as known rather than missed.
 */

/** A node of a materialized-path tree — the only shape anything here needs. */
export interface PathNode {
  readonly id: string;
  readonly path: string;
}

/** A node whose depth also matters. */
export interface PathDepthNode extends PathNode {
  readonly depth: number;
}

/**
 * The path prefix matching every descendant of `node`.
 *
 * `LIKE '<prefix>%'` — or Prisma's `startsWith` — is the subtree read, and it is
 * one index scan at any depth.
 */
export function descendantPrefix(node: PathNode): string {
  return `${node.path}${node.id}/`;
}

/** The `path` and `depth` a new child of `parent` gets. A root (null parent) is `/` at depth 0. */
export function childPathDepth(parent: PathDepthNode | null): { path: string; depth: number } {
  if (!parent) return { path: "/", depth: 0 };
  return { path: descendantPrefix(parent), depth: parent.depth + 1 };
}

/** The ancestor ids encoded in a path, root first, excluding the node itself. */
export function ancestorIdsFromPath(path: string): string[] {
  return path.split("/").filter(Boolean);
}

/**
 * Is `candidate` inside `ancestor`'s subtree — including being `ancestor` itself?
 *
 * This is the cycle check, and it is a **prefix test**, which is why depth is
 * irrelevant to it: moving a node under its own child and moving it under a
 * descendant four levels down are the same comparison. A cycle guard written as
 * a parent-walk instead is the one that works at depth 1 and is quietly wrong
 * further down.
 */
export function isWithinSubtree(candidate: PathNode, ancestor: PathNode): boolean {
  return candidate.id === ancestor.id || candidate.path.startsWith(descendantPrefix(ancestor));
}

/**
 * Refuse a node that would sit deeper than `max`.
 *
 * `parentDepth` is null for a root. The limit and the message key are the
 * caller's, because each tree bounds itself for its own reason and the person
 * reading the refusal is a different person in each.
 */
export function assertWithinMaxDepth(
  parentDepth: number | null,
  max: number,
  messageKey: string,
): void {
  const newDepth = parentDepth === null ? 0 : parentDepth + 1;
  if (newDepth > max) {
    // `max + 1` because the limit is expressed to a reader as a number of
    // LEVELS, and depth is 0-based.
    throw new BadRequestError({ messageKey, params: { max: max + 1 } });
  }
}

/** One row a reparent must rewrite. */
export interface PathRewrite {
  readonly id: string;
  readonly path: string;
  readonly depth: number;
}

/** Everything a subtree move has to write. */
export interface ReparentWrites {
  /** The moved node itself, with its new parent. */
  readonly node: PathRewrite & { readonly parentId: string | null };
  /** Every descendant, with its path re-prefixed and its depth shifted by one delta. */
  readonly descendants: PathRewrite[];
}

/**
 * Compute the rows a subtree move must rewrite — the whole subtree, not just
 * the node.
 *
 * The half that is easy to get wrong and impossible to see in a diff: a move
 * changes every descendant's `path` **and** its `depth`, and the depth change is
 * a single delta applied uniformly rather than a recomputation per row. Moving a
 * three-level subtree up one level shifts every row in it by −1, and a
 * implementation that rewrote paths but left depths behind would pass every test
 * that only reads the moved node.
 *
 * Pure by design: the caller supplies the descendants it read and applies the
 * writes it gets back, in its own transaction. That is what keeps this file free
 * of Prisma and testable without a database — and what stops it becoming the
 * generic tree service both trees would have to bend to.
 */
export function reparentWrites(
  node: PathDepthNode,
  newParent: PathDepthNode | null,
  descendants: readonly PathDepthNode[],
): ReparentWrites {
  const oldPrefix = descendantPrefix(node);
  const { path: newPath, depth: newDepth } = childPathDepth(newParent);
  const newPrefix = `${newPath}${node.id}/`;
  const depthDelta = newDepth - node.depth;

  return {
    node: { id: node.id, parentId: newParent?.id ?? null, path: newPath, depth: newDepth },
    descendants: descendants.map((d) => ({
      id: d.id,
      path: newPrefix + d.path.slice(oldPrefix.length),
      depth: d.depth + depthDelta,
    })),
  };
}
