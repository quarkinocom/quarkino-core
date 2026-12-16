import { bustRedirects } from "../../lib/cache/redirect-cache.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { bustContentPagesForEntry, bustPageDependency } from "./content-page.service.js";
import { descendantsOf, placeEntryInTree } from "./entry-hierarchy.service.js";

/**
 * Set (or clear) an entry's parent, moving its whole subtree with it, and drop
 * what the move made stale.
 *
 * AFTER the commit, never inside it, as `updateEntry` says of its own bust.
 * Until #1311 a move busted nothing: the redirect cache went on answering for
 * the old URLs as it had before the redirects were written, the negative
 * answer included, and every page of the subtree kept the trail and the
 * address of the place it had left, until each entry's TTL.
 */
export async function setEntryParent(
  entryId: string,
  parentId: string | null,
  access: AdminAccess,
): ReturnType<typeof placeEntryInTree> {
  const result = await placeEntryInTree(entryId, parentId, access);
  if (result.moved > 0) {
    if (result.redirects > 0) await bustRedirects();
    // The moved entry's page, the pages that embed it, and the facets.
    await bustContentPagesForEntry(entryId);
    // Each descendant's own page: its trail names the chain that moved.
    for (const below of await descendantsOf(entryId)) {
      await bustPageDependency("entry", below.id);
    }
  }
  return result;
}
