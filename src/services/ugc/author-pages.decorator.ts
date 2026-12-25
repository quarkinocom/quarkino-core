import { defineDecorator } from "../decoration/define.js";
import { ACCOUNT_STANDING_CHANGE } from "../../modules/kernel/public/accounts.js";
import { listEntryIdsWithPublicPostsBy } from "../../repositories/ugc/ugc-post.repository.js";
import { bustContentPagesForEntry } from "../../modules/content/public/pages.js";

/** How many entries' pages are refreshed at once. */
const BUST_BATCH = 50;

/**
 * The pages that showed an account's comments and reviews, refreshed when the
 * account is deactivated, reactivated or erased (#251). A merge needs nothing:
 * it refuses an account that is not active, and moves the posts from one
 * active account to another, so nothing a page counts changes.
 *
 * The public reads leave out an inactive author's posts, and the composed page
 * caches what they showed and counted. The entries are read BEFORE the change, while an
 * erased account's posts still exist, and their pages are busted AFTER the
 * commit, in batches, so a rebuild reads the new state. From this side rather
 * than as a dependency the page records: an entry with ten thousand reviews
 * would otherwise read and index every author on each rebuild, for a change
 * that hardly ever happens.
 */
export const pagesFollowTheAuthor = defineDecorator(ACCOUNT_STANDING_CHANGE, {
  key: "ugc.author-pages",
  order: 100,
  decorate: (inner) => async (change) => {
    const afterInner = await inner(change);
    const entryIds = await listEntryIdsWithPublicPostsBy(change.userId);
    return async () => {
      await afterInner();
      for (let at = 0; at < entryIds.length; at += BUST_BATCH) {
        await Promise.all(entryIds.slice(at, at + BUST_BATCH).map(bustContentPagesForEntry));
      }
    };
  },
});
