import { BadRequestError } from "../../utils/app-error.js";
import { assertWithinMaxDepth } from "../tree/materialized-path.js";

/**
 * Structural guards for taxonomy terms. Terms carry a materialized `path`, so
 * depth and descendant checks are cheap; all tree rules live here so the schema
 * stays a plain adjacency list. Depth is 0-based (a root term has depth 0).
 *
 * The generic path ARITHMETIC — the descendant prefix, the child path/depth, the
 * subtree cycle test and the depth bound — moved to
 * `services/tree/materialized-path.ts` in M54 T54.3, when geography became a
 * second tree with the same convention. The names below are unchanged and this
 * module is still where a taxonomy rule is looked up; what changed is that
 * there is one copy of the arithmetic instead of two that agree until one is
 * edited. `MAX_TERM_DEPTH` and `term.too_deep` stay HERE, because the limit and
 * the message are taxonomy's to choose.
 */
export const MAX_TERM_DEPTH = 5; // up to 6 nesting levels (0..5)

/**
 * How many terms one taxonomy may hold (#431 AC 7, #730).
 *
 * The public tree read returns a taxonomy WHOLE — nested, localized, with a
 * facet count on every node — and caches the result under one key. Unbounded,
 * the response and the cache value grow together until one of them is the
 * problem, and that failure is not gradual slowness: it arrives all at once,
 * on whichever instance first curates a large vocabulary.
 *
 * **The bound is on the WRITE, and the alternatives were considered rather
 * than overlooked.** Paginating the tree was the obvious answer and is the
 * wrong one: a tree is consumed whole — to render a menu, a breadcrumb, a
 * filter panel — so paging it makes every consumer assemble the thing it asked
 * for, to solve a problem no consumer has. A depth cap already exists and is a
 * different limit (`MAX_TERM_DEPTH`); a wide flat vocabulary is exactly the
 * shape that gets past it. Refusing the 1001st term instead says the honest
 * thing at the only moment somebody can act on it, to the one person who can.
 *
 * **A constant, not a setting.** A configurable ceiling invites raising the
 * number, which is how the design question stops being asked. An instance that
 * genuinely needs thousands of terms is describing GEOGRAPHY or a catalogue,
 * and those are `Division` and the product tree — both of which page their
 * reads, because both were built knowing they would be large.
 *
 * A thousand is far above any editorial vocabulary (the seeded ones hold tens)
 * and far below the size at which the whole-tree read is the problem. Enforced
 * on CREATE only, so a taxonomy that is somehow already larger keeps working
 * and simply cannot grow — adoption is invisible until somebody tries to cross
 * it.
 */
export const MAX_TERMS_PER_TAXONOMY = 1000;

/** A non-hierarchical (flat, tag-like) taxonomy forbids any parent. */
export function assertHierarchy(hierarchical: boolean, parentId: string | null | undefined): void {
  if (!hierarchical && parentId) {
    throw new BadRequestError({ messageKey: "term.taxonomy_flat" });
  }
}

/** The depth a term under `parentDepth` (null = root) would get must be bounded. */
export function assertDepth(parentDepth: number | null): void {
  assertWithinMaxDepth(parentDepth, MAX_TERM_DEPTH, "term.too_deep");
}

/** One taxonomy's term count is bounded; `current` is what it holds today. */
export function assertWithinMaxTerms(current: number): void {
  if (current >= MAX_TERMS_PER_TAXONOMY) {
    throw new BadRequestError({
      messageKey: "term.too_many",
      params: { max: MAX_TERMS_PER_TAXONOMY },
    });
  }
}

/** A parent must belong to the same taxonomy as the term. */
export function assertSameTaxonomy(parentTaxonomyId: string, taxonomyId: string): void {
  if (parentTaxonomyId !== taxonomyId) {
    throw new BadRequestError({ messageKey: "term.parent_other_taxonomy" });
  }
}

/** At most one image source — an icon-pack slug OR an uploaded asset. */
export function assertIconChoice(
  iconSlug: string | null | undefined,
  imageAssetId: string | null | undefined,
): void {
  if (iconSlug && imageAssetId) {
    throw new BadRequestError({ messageKey: "term.icon_or_image" });
  }
}

/**
 * Whether a term sits within another's subtree — used to reject a reparent that
 * would form a cycle (moving a term under its own descendant).
 *
 * Re-exported rather than reimplemented: this is the shared prefix test, and
 * geography's cycle guard is the same call. Kept under this name so every
 * existing taxonomy caller and its tests are untouched.
 */
export { isWithinSubtree } from "../tree/materialized-path.js";
