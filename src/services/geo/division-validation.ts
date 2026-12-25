import { BadRequestError } from "../../utils/app-error.js";
import { assertWithinMaxDepth, isWithinSubtree } from "../tree/materialized-path.js";
import { DivisionLevel } from "../../generated/prisma/client.js";

/**
 * Structural guards for the division tree (M54 T54.3).
 *
 * Everything generic — the descendant prefix, the child path/depth, the cycle
 * test and the depth bound — comes from `services/tree/materialized-path.ts`
 * and is the SAME code taxonomy runs. What lives here is the one rule geography
 * has that taxonomy has no use for: a child's level.
 */

/**
 * The six tiers, shallowest first. The ORDER is the rule — this array is what
 * "deeper than" means, and adding a tier means inserting it here.
 */
export const DIVISION_LEVELS: readonly DivisionLevel[] = [
  DivisionLevel.CONTINENT,
  DivisionLevel.COUNTRY,
  DivisionLevel.PROVINCE,
  DivisionLevel.CITY,
  DivisionLevel.TOWN,
  DivisionLevel.NEIGHBOURHOOD,
];

/** Where a level sits in the ladder. `CONTINENT` is 0. */
export function levelRank(level: DivisionLevel): number {
  return DIVISION_LEVELS.indexOf(level);
}

/**
 * The deepest a division may sit, DERIVED from the ladder rather than typed as
 * a number somebody has to keep in step with the enum.
 *
 * ## This bound is a backstop, and saying so is the point
 *
 * {@link assertChildLevelIsDeeper} requires each child's level to be strictly
 * deeper than its parent's, and there are six levels — so a legal tree cannot
 * exceed depth 5 by construction, and this assertion can never fire on input a
 * caller supplies. It is here because AC 6 asks for a declared maximum that is
 * enforced, and because a bug in the level rule should hit a second wall rather
 * than write an unbounded path.
 *
 * The consequence matters for testing and is easy to get wrong: the depth guard
 * cannot be exercised through the API, because the level guard refuses first
 * with a different message. Its test therefore calls it DIRECTLY. A test that
 * built a deep chain and asserted a 400 would be measuring the level rule and
 * reporting it as the depth rule — the overlapping-guard trap, where deleting a
 * guard leaves its test green because a neighbour refuses the same request.
 */
export const MAX_DIVISION_DEPTH = DIVISION_LEVELS.length - 1;

/**
 * A child's level must be DEEPER than its parent's — and need not be the next
 * one down (AC 3, AC 4).
 *
 * The second half is the one a reader will assume is a bug. A `CITY` directly
 * under a `COUNTRY` is correct: administrative depth is not uniform, several
 * countries have no province tier at all, and a rule demanding the next tier
 * would make those countries unrepresentable. That is the whole reason this is
 * a tree rather than six typed columns.
 *
 * The refusal names BOTH levels, because "invalid parent" leaves an operator
 * comparing two dropdowns to work out which way round the rule goes.
 */
export function assertChildLevelIsDeeper(
  childLevel: DivisionLevel,
  parentLevel: DivisionLevel | null,
): void {
  if (parentLevel === null) return;
  if (levelRank(childLevel) <= levelRank(parentLevel)) {
    throw new BadRequestError({
      messageKey: "geo.level_not_deeper",
      params: { child: childLevel, parent: parentLevel },
      terms: { child: `geo.level.${childLevel}`, parent: `geo.level.${parentLevel}` },
    });
  }
}

/** The declared depth bound — see {@link MAX_DIVISION_DEPTH} for why it is a backstop. */
export function assertDivisionDepth(parentDepth: number | null): void {
  assertWithinMaxDepth(parentDepth, MAX_DIVISION_DEPTH, "geo.too_deep");
}

/**
 * Refuse a move that would put a division inside its own subtree (AC 2).
 *
 * The shared prefix test, so depth is irrelevant to it: moving a node under its
 * own child and moving it under a descendant four levels down are one
 * comparison. Its own message key, so a test can tell this refusal from the
 * level refusal and the depth refusal — three guards answer the same request
 * shape with the same status code, and a test asserting only the status would
 * survive two of them being deleted.
 */
export function assertNoCycle(
  node: { id: string; path: string },
  newParent: { id: string; path: string } | null,
): void {
  if (!newParent) return;
  if (isWithinSubtree(newParent, node)) {
    throw new BadRequestError({ messageKey: "geo.cycle" });
  }
}
