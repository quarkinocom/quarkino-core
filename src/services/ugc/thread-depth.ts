import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { findEntryById } from "../../repositories/content/entry.repository.js";
import { findUgcPostById } from "../../repositories/ugc/ugc-post.repository.js";
import { SYSTEM_VIEWER } from "../authz/visibility.js";
import { resolveUgcConfig } from "./ugc-config.service.js";

/**
 * One answer to "how deep may this thread go" (#960).
 *
 * ## Why this is a module and not two comparisons
 *
 * `ugc.maxDepth` was enforced in two places that had never met: the public
 * write compared `depthOf(parent) + 1 > config.maxDepth`, and the renderer
 * recursed `while (depth < maxDepth)`. They agree — the deepest post a write
 * allows is the deepest one a render shows — but they agree by **arithmetic
 * coincidence**, in two files, in two spellings of the same off-by-one. A third
 * site read neither: `replyToUgc` had no depth check at all, so an official
 * reply past the limit was accepted, stored `APPROVED` and `isOfficial`, and
 * never rendered. The moderator was then emailed about a reply nobody sees.
 *
 * Two constants agreeing today is the defect rather than the fix, which is why
 * the repair is one predicate both sides call rather than a third comparison
 * added to the third site.
 *
 * ## The off-by-one, stated once
 *
 * A top-level post is depth **1**. A type configured `maxDepth: 3` therefore
 * holds a root, a reply and a reply to that reply — three levels — and the
 * third may not be replied to. Written out because every bug in this area has
 * been an argument about whether the root counts.
 */

/** A top-level post's depth. */
export const ROOT_DEPTH = 1;

/**
 * May a post sitting at `parentDepth` receive a reply?
 *
 * The renderer asks the same question of the post it is about to recurse into,
 * which is why it is phrased about the PARENT rather than about the new post:
 * `parentDepth < maxDepth` is the renderer's form and `parentDepth + 1 <=
 * maxDepth` is the writer's, and they are one expression written twice.
 */
export function acceptsReplyAt(parentDepth: number, maxDepth: number): boolean {
  return parentDepth + 1 <= maxDepth;
}

/**
 * The nesting depth configured for an entry's content type.
 *
 * Falls back to {@link DEFAULT_MAX_DEPTH} when the type carries no UGC block —
 * which is the same number `defaultUgcConfig()` hands every other reader, so a
 * type nobody configured behaves the same way whichever surface asks.
 *
 * 🔴 It does NOT refuse a type whose UGC is switched off, deliberately.
 * `assertUgcEnabled` would, and using it here would newly 404 an official reply
 * on a thread whose type was disabled after the thread existed — a moderator's
 * ability to answer what is already published is not what #960 is about.
 */
export async function maxDepthForEntry(entryId: string): Promise<number> {
  const entry = await findEntryById(entryId, { viewer: SYSTEM_VIEWER });
  if (!entry) return DEFAULT_MAX_DEPTH;
  const type = await findContentTypeById(entry.contentTypeId);
  return resolveUgcConfig(type?.config ?? null)?.maxDepth ?? DEFAULT_MAX_DEPTH;
}

/**
 * What a type that has never been configured allows — `defaultUgcConfig()`'s
 * own value, named here so the fallback above and the default are one number.
 */
export const DEFAULT_MAX_DEPTH = 3;

/** Depth of a post in its thread (a top-level post is {@link ROOT_DEPTH}). */
export async function depthOf(postId: string): Promise<number> {
  let depth = ROOT_DEPTH;
  let current = await findUgcPostById(postId);
  while (current?.parentId) {
    depth += 1;
    // A safety valve, not a limit: configs cap at UGC_MAX_NESTING_DEPTH, so a
    // chain longer than this is corrupt data rather than a deep thread, and
    // walking it for ever would be the worse failure.
    if (depth > 10) break;
    current = await findUgcPostById(current.parentId);
  }
  return depth;
}
