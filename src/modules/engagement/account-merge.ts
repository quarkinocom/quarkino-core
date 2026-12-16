import {
  defineAccountMergeStep,
  moveRowsWhereFree,
  type AccountMergeStep,
} from "../kernel/public/accounts.js";

/**
 * Engagement's part of a merge of two accounts (M81 T81.12, D81.10). Posts,
 * cases and submissions `move` (`models.ts`); these are the rows that exist
 * once per person.
 */

/**
 * A reaction and a report are one per person per post. The absorbed account's
 * moves unless the survivor already reacted to, or reported, the same thing;
 * a clashing one is left where it is, so no count a reader sees changes
 * because two accounts were found to be one.
 */
const reactions = defineAccountMergeStep({
  key: "engagement.reactions",
  order: 800,
  async run(tx, context) {
    const reacted = await moveRowsWhereFree(
      tx,
      "UgcReaction",
      { column: "userId", unique: [["postId"], ["entryId"]] },
      context,
    );
    const reported = await moveRowsWhereFree(
      tx,
      "UgcReport",
      { column: "reporterId", unique: [["postId"]] },
      context,
    );
    return { reactionsMoved: reacted.moved, reportsMoved: reported.moved };
  },
});

/**
 * The public profile and the newsletter subscription, one of each per account.
 *
 * A public profile moves where the survivor has none. Where it has one, the
 * absorbed account's is REMOVED: it is a public page, and a page must not
 * stay up for an account that no longer exists. It is the one row a merge
 * deletes outside the credentials, and an erasure deletes it for the same
 * reason.
 *
 * A subscription is an address's, and is linked to an account only for the
 * person's convenience. The link follows the person where the survivor has
 * none; otherwise the row stays what it is, a subscription of that address.
 */
const profiles = defineAccountMergeStep({
  key: "engagement.profiles",
  order: 810,
  async run(tx, context) {
    const own = await tx.publicProfile.count({ where: { userId: context.intoUserId } });
    let removed = 0;
    if (own > 0) {
      removed = (await tx.publicProfile.deleteMany({ where: { userId: context.fromUserId } }))
        .count;
    }
    const profile = await moveRowsWhereFree(
      tx,
      "PublicProfile",
      { column: "userId", unique: [[]] },
      context,
    );
    const newsletter = await moveRowsWhereFree(
      tx,
      "NewsletterSubscriber",
      { column: "userId", unique: [[]] },
      context,
    );
    return {
      publicProfileMoved: profile.moved,
      publicProfileRemoved: removed,
      newsletterLinked: newsletter.moved,
    };
  },
});

export const ENGAGEMENT_MERGE_STEPS: readonly AccountMergeStep[] = Object.freeze([
  reactions,
  profiles,
]);
