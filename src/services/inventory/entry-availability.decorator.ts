import { ENTRY_AFTER_SAVE } from "../../modules/content/public/entry-points.js";
import { mirrorEntryAvailability } from "../../repositories/catalog/product-unit.repository.js";
import { defineDecorator } from "../decoration/define.js";

/**
 * A product's units follow its entry (M38 T38.1b): an operator editing the
 * availability field by hand is the seventh path that moves stock, and the
 * only one that is not a reservation transition. Commerce's part of
 * `content.entry.afterSave`, so it runs inside the save's own transaction and
 * content's repository names no unit.
 */
export const unitsFollowTheEntry = defineDecorator(ENTRY_AFTER_SAVE, {
  key: "commerce.entry-availability",
  order: 100,
  decorate: (inner) => async (saved) => {
    await inner(saved);
    await mirrorEntryAvailability(saved.tx, saved.entryId, saved.before, saved.after);
  },
});
