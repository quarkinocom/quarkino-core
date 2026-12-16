import {
  defineAccountMergeStep,
  moveRowsWhereFree,
  type AccountMergeStep,
} from "../kernel/public/accounts.js";

/**
 * Content's part of a merge of two accounts (M81 T81.12, D81.10): what a
 * person saved. A saved search is named once per account and an entry is in a
 * collection once per account, so each moves unless the survivor has its
 * equal, and is otherwise left with the absorbed account.
 */
const saved = defineAccountMergeStep({
  key: "content.saved",
  order: 700,
  async run(tx, context) {
    const searches = await moveRowsWhereFree(
      tx,
      "SavedSearch",
      { column: "userId", unique: [["name"]] },
      context,
    );
    const items = await moveRowsWhereFree(
      tx,
      "CollectionItem",
      { column: "userId", unique: [["collectionId"]] },
      context,
    );
    return { savedSearchesMoved: searches.moved, collectionItemsMoved: items.moved };
  },
});

export const CONTENT_MERGE_STEPS: readonly AccountMergeStep[] = Object.freeze([saved]);
