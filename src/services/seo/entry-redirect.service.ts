import type { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { ConflictError } from "../../utils/app-error.js";
import { normalisePath } from "./url-path.js";
import { canonicalPathOf } from "./canonical-url.js";
import { patternedPathIn } from "./address-rules.js";

/**
 * Automatic redirects when an entry moves (M47 T47.1c).
 *
 * #108 calls this the single highest-value part of the milestone, and the
 * 57-module precedent never built it: changing a slug there silently discards
 * every link anybody ever made to the old one — every printed URL, every
 * inbound link, and all the accumulated search ranking.
 *
 * ## Hooked at the WRITE, not at the callers
 *
 * This is called from inside `updateEntry`'s transaction, which is the single
 * place an entry's `slug` or `urlEncode` is written. That is deliberate and it
 * is what T47.1c AC6 is really asking for: "assert that EVERY path which can
 * change a slug creates a redirect" is an assertion that rots the moment
 * somebody adds a seventh path, unless the redirect is created where the column
 * is written rather than at each caller. The admin editor, a bulk edit, a
 * translation write and a restore all reach the same function, so none of them
 * can forget.
 *
 * It also means the redirect and the move are ATOMIC. A slug change that
 * committed while its redirect failed would be the exact broken state this
 * feature exists to prevent.
 *
 * ## What is deliberately NOT here yet
 *
 * AC7 asks for redirects for every DESCENDANT whose composed URL changed when a
 * parent moves. Composed URLs are M44 T44.5b and do not exist on this base —
 * an entry's public path today is its own `canonicalPath` or `/{slug}` and
 * contains no ancestor, so no descendant's URL can change when a parent moves.
 *
 * D47.3 settles the ordering (this lands first, M44 gains an entry criterion
 * that it has), so what M47 owes M44 is the MECHANISM, and that is
 * `recordPathMoves` below: it takes many moves and writes them in one
 * operation, collapsing chains and refusing loops exactly as a manual redirect
 * would. When M44 composes a path from its ancestors it computes the affected
 * descendants and hands them here; it does not get to write redirects its own
 * way. `entry-redirects.test.ts` drives that bulk path directly with a stubbed
 * set of moves, so the machinery M44 will rely on is tested before M44 exists.
 */

/** The columns this needs to decide whether an entry moved, and from where. */
export interface EntryPathSnapshot {
  slug: string;
  /** Its address under its type's path pattern; absent means `/{slug}`. */
  composedPath?: string | null;
  seo: Prisma.JsonValue | null;
  status: string;
}

/** A single "this path became that path". */
export interface PathMove {
  from: string;
  to: string;
}

/**
 * The public path of an entry.
 *
 * `canonicalPathOf` (M65 T65.2), which is now the ONE implementation of this
 * rule — it used to be written out here and in four other places, agreeing by
 * discipline. A redirect can never be created for a path the sitemap would not
 * have published, and that is now true by construction rather than by two
 * comments promising each other.
 */
export function entryPublicPath(entry: EntryPathSnapshot): string | null {
  return canonicalPathOf(entry);
}

/**
 * Was this entry ever reachable by the public at the path it is leaving?
 *
 * AC4: a draft that has never been published has no accumulated links, so a
 * redirect from its old path would be a row nobody will ever follow — and a
 * table full of those is a table an operator stops trusting.
 */
export function wasPubliclyAddressable(before: EntryPathSnapshot): boolean {
  return before.status === "PUBLISHED";
}

/**
 * Write the redirects for a set of moves, in ONE operation.
 *
 * Every rule a manual redirect obeys is obeyed here too (AC8) — a generated
 * redirect is not a privileged kind:
 *
 *   · a move to the same path writes nothing;
 *   · an existing redirect FROM the new path is deleted, because the entry now
 *     lives there and a rule pointing away from it would send visitors past it;
 *   · chains are COLLAPSED rather than walked (AC2): every redirect that
 *     pointed at the old path is re-pointed at the new one, so a slug changed
 *     twice leaves `oldest → newest` and not a two-hop chain;
 *   · a redirect that would point at itself after collapsing is removed rather
 *     than left as a loop (AC5) — which is exactly what a slug changed BACK to
 *     a previous value produces.
 *
 * Runs on the caller's transaction so the redirect and the move commit
 * together.
 */
export async function recordPathMoves(
  tx: Prisma.TransactionClient,
  moves: readonly PathMove[],
): Promise<number> {
  let written = 0;

  for (const move of moves) {
    const from = normalisePath(move.from);
    const to = normalisePath(move.to);
    if (!from || !to || from === to) continue;

    // The entry now lives at `to`. A redirect whose SOURCE is `to` would send
    // every visitor straight past the page that has just moved there.
    //
    // 🔴 Which of them may be removed is decided by who wrote it (F-415). A rule
    // the SYSTEM made — the "slug changed back to a previous value" case, which
    // is what stops it becoming a loop (AC5) — goes. A rule an operator wrote by
    // hand is theirs: the move is REFUSED with a 409 that names the path, and
    // they decide whether the rule or the move gives way. A disabled one is
    // treated as absent (F-416) and is left where it is.
    const handWritten = await tx.redirect.findFirst({
      where: { sourcePath: to, provenance: { not: "AUTOMATIC" }, enabled: true },
      select: { id: true },
    });
    if (handWritten) {
      throw new ConflictError({
        messageKey: "redirect.path_taken_by_rule",
        params: { path: to },
      });
    }
    const shadowing = await tx.redirect.deleteMany({
      where: { sourcePath: to, provenance: "AUTOMATIC" },
    });
    if (shadowing.count > 0) {
      logger.info(
        { path: to, removed: shadowing.count },
        "removed an automatic redirect that pointed away from a path content has just moved to",
      );
    }

    // Collapse: anything that pointed at the old path now points at the new
    // one, so the oldest URL still resolves in a single hop (AC2).
    await tx.redirect.updateMany({
      where: { target: from, targetKind: "internal" },
      data: { target: to },
    });
    // …and a rule that has just been made to point at its own source is a loop
    // rather than a redirect. It is removed, not kept.
    await tx.redirect.deleteMany({
      where: { sourcePath: to, target: to, provenance: "AUTOMATIC" },
    });

    await tx.redirect.upsert({
      where: { sourcePath: from },
      create: {
        sourcePath: from,
        target: to,
        targetKind: "internal",
        // 301: the page moved permanently, which is what a slug change means
        // and what passes the accumulated ranking to the new URL.
        statusCode: 301,
        provenance: "AUTOMATIC",
        // Null: the SYSTEM created this, and naming whoever happened to save
        // the entry would be a small lie in an audited surface.
        createdById: null,
      },
      // An operator may have already made a rule for this path by hand. Their
      // decision wins over the automatic one — the target is theirs to choose,
      // and silently overwriting it would be the system arguing with them.
      update: {},
    });
    // …but a DISABLED automatic rule left from an earlier move is not anybody's
    // decision, and kept as it was it made the moved page's old address dead
    // (F-416): it is re-pointed and switched back on.
    await tx.redirect.updateMany({
      where: { sourcePath: from, provenance: "AUTOMATIC", enabled: false },
      data: { enabled: true, target: to, targetKind: "internal", statusCode: 301 },
    });
    written += 1;
  }

  if (written > 0) {
    logger.info({ moves: written }, "created automatic redirects for moved content");
  }
  return written;
}

/**
 * Mirror a slug or URL-key change into a redirect, inside the entry's own
 * transaction.
 *
 * Called from `updateEntry` for the reason at the top of this file. Silent when
 * nothing that decides the public path changed, which is the overwhelming
 * majority of entry writes.
 */
export async function mirrorEntryPathChange(
  tx: Prisma.TransactionClient,
  before: EntryPathSnapshot | null,
  after: EntryPathSnapshot & { contentTypeId: string },
): Promise<number> {
  if (!before) return 0;
  if (!wasPubliclyAddressable(before)) return 0;

  // Nothing was read before this: a save that touches neither writes no redirect.
  if (before.slug === after.slug && entryPublicPath(before) === entryPublicPath(after)) return 0;
  // A type with a path pattern of its own addresses the entry there and not at
  // `/{slug}` (#304): the rule is from the address the visitor's link holds.
  const patterned = await patternedPathIn(tx, after.contentTypeId);
  const from = entryPublicPath({ ...before, composedPath: patterned(before.slug) });
  const to = entryPublicPath({ ...after, composedPath: patterned(after.slug) });
  if (!from || !to || from === to) return 0;

  return recordPathMoves(tx, [{ from, to }]);
}
