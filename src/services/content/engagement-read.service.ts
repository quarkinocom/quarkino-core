import { groupViewTotals } from "../../repositories/content/visit.repository.js";
import { getBotFilteringSince } from "./visit.service.js";
import {
  groupReactionTotals,
  myEntryReactionsFor,
} from "../../repositories/ugc/ugc-reaction.repository.js";
import {
  groupRelationTotals,
  heldRelations,
  relationTotalsForEntries,
} from "../user/user-relation.service.js";

/**
 * How every engagement figure is shaped and resolved for a public read
 * (M44 T44.1c).
 *
 * ## Why one module rather than three
 *
 * T44.1c AC4 asks that views, reactions and favourites follow the IDENTICAL
 * sister-locale rule. The reliable way to make three things follow one rule is
 * not to write the rule down three times — it is to have one place that answers
 * "per locale or per group", and to make every count go through it. The three
 * counts arrive from different tables and leave in the same shape.
 *
 * ## Why both figures are always named
 *
 * "How many people read the Italian version" and "how many people read this
 * piece" are different questions and both are legitimate. An API that returned
 * one of them as `views` would be answering whichever question the
 * implementation happened to pick, and an editor comparing two pieces would
 * have no way to know which. So neither is called `views`: one is `thisLocale`
 * and the other is `translationGroup`, and a caller cannot take one for the
 * other by accident.
 */

/** One engagement figure, counted both ways. */
export interface EngagementCount {
  /** This entry alone — the locale row that was asked for. */
  thisLocale: number;
  /** Every locale of the same piece, summed. Equal to `thisLocale` for an untranslated piece. */
  translationGroup: number;
}

/** How a piece has been reacted to. */
export interface PublicReactions {
  /** Positive reactions, counted both ways. */
  up: EngagementCount;
  /** Negative reactions. The value is signed and nothing clamps it (D44.4). */
  down: EngagementCount;
  /**
   * The caller's own reaction: `1`, `-1`, or `0` for none.
   *
   * `null` — not `0` — when the caller is not signed in, because "I have not
   * reacted" and "you do not know who I am" are different answers and a
   * storefront rendering a toggle needs to tell them apart.
   */
  mine: number | null;
}

/** How many people have kept this piece, and whether the caller is one of them. */
export interface PublicFavourites extends EngagementCount {
  /** `null` when the caller is not signed in — the same distinction reactions draw. */
  mine: boolean | null;
}

/** The engagement block on a public entry. */
export interface PublicEngagement {
  views: EngagementCount;
  /**
   * The day crawler reads began being told apart from human ones, `YYYY-MM-DD`,
   * or `null` when they never have been (M55 T55.2b AC4).
   *
   * It rides beside `views` rather than in a separate call because a chart that
   * bends needs its explanation ATTACHED to it, not available somewhere else. A
   * view series that changed basis halfway with nothing saying so reads as a
   * change in readership, and the reader has no way to find out otherwise.
   *
   * `views` itself is unchanged and always counts ALL recorded reads, crawlers
   * included, so no historical number moves.
   */
  botFilteringSince: string | null;
  reactions: PublicReactions;
  favourites: PublicFavourites;
}

/** What the resolver needs to know about each entry on the page. */
export interface EngagementSubject {
  id: string;
  translationGroupId: string;
  /**
   * The tenant this row belongs to.
   *
   * Carried so every GROUP aggregate below can be keyed on it as well as on the
   * translation group. Summing across locales must never quietly become summing
   * across tenants: that failure is one number, slightly too large, with
   * nothing about it to say so, and it would ship.
   */
  organizationId: string;
  viewCount: number;
  likeCount: number;
  dislikeCount: number;
}

/**
 * Resolve the engagement block for a page of entries, in a bounded number of
 * queries regardless of how many entries there are.
 *
 * One grouped query for the whole page, not one per row. The per-locale figure
 * needs no query at all — it is the cached column on the entry, which is what
 * that column exists for.
 */
export async function resolveEngagement(
  subjects: EngagementSubject[],
  viewerId: string | null = null,
): Promise<Map<string, PublicEngagement>> {
  const out = new Map<string, PublicEngagement>();
  if (subjects.length === 0) return out;

  const groupKeys = subjects.map((s) => ({
    translationGroupId: s.translationGroupId,
    organizationId: s.organizationId,
  }));
  const ids = subjects.map((s) => s.id);
  // Three batched reads for a page of any size — and the caller's own
  // reactions are only fetched when there IS a caller, so a guest read costs
  // nothing for a field they will never see.
  const [
    viewsByGroup,
    reactionsByGroup,
    favouritesByGroup,
    favouritesByEntry,
    mine,
    myFavourites,
    botFilteringSince,
  ] = await Promise.all([
    groupViewTotals(groupKeys),
    groupReactionTotals(groupKeys),
    groupRelationTotals("favourite", groupKeys),
    relationTotalsForEntries("favourite", ids),
    viewerId ? myEntryReactionsFor(ids, viewerId) : Promise.resolve(new Map<string, number>()),
    viewerId
      ? heldRelations(viewerId, "favourite", "entry", ids)
      : Promise.resolve(new Set<string>()),
    // One settings read for the whole page, not one per row.
    getBotFilteringSince(),
  ]);

  for (const subject of subjects) {
    const group = reactionsByGroup.get(subject.translationGroupId);
    out.set(subject.id, {
      views: {
        thisLocale: subject.viewCount,
        // Falls back to the entry's own count rather than to zero: a group with
        // no row in the aggregate is a group of one, and reporting zero for a
        // piece that has been read would be worse than reporting it twice.
        translationGroup: viewsByGroup.get(subject.translationGroupId) ?? subject.viewCount,
      },
      botFilteringSince,
      reactions: {
        up: {
          thisLocale: subject.likeCount,
          translationGroup: group?.likeCount ?? subject.likeCount,
        },
        down: {
          thisLocale: subject.dislikeCount,
          translationGroup: group?.dislikeCount ?? subject.dislikeCount,
        },
        mine: viewerId ? (mine.get(subject.id) ?? 0) : null,
      },
      favourites: {
        thisLocale: favouritesByEntry.get(subject.id) ?? 0,
        translationGroup:
          favouritesByGroup.get(subject.translationGroupId) ??
          favouritesByEntry.get(subject.id) ??
          0,
        mine: viewerId ? myFavourites.has(subject.id) : null,
      },
    });
  }
  return out;
}

/**
 * The same block with the reader's own marks in it, for a body composed for
 * nobody in particular: what a shared page cache holds (#336).
 */
export async function withOwnMarks(
  engagement: PublicEngagement,
  entryId: string,
  viewerId: string,
): Promise<PublicEngagement> {
  const [mine, favourites] = await Promise.all([
    myEntryReactionsFor([entryId], viewerId),
    heldRelations(viewerId, "favourite", "entry", [entryId]),
  ]);
  return {
    ...engagement,
    reactions: { ...engagement.reactions, mine: mine.get(entryId) ?? 0 },
    favourites: { ...engagement.favourites, mine: favourites.has(entryId) },
  };
}
