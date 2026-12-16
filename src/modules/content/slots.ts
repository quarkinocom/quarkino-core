import {
  assertReadableColumnsHoldNoPersonalData,
  defineAssistAction,
} from "../../services/assist/define.js";
import type { AssistActionDefinition } from "../../services/assist/types.js";
import { defineFilter } from "../../services/content/filters/define.js";
import type { FilterDefinition } from "../../services/content/filters/types.js";
import { defineSitemapContributor } from "../../services/seo/sitemap/define.js";
import type { SitemapContributor } from "../../services/seo/sitemap/types.js";
import { governanceOf } from "../composition.js";
import { declareSlot, type DeclaredSlot } from "../declared-slots.js";

/**
 * The extension points of content's own domain (M76 T76.2, D76.8): declared
 * here, where their entries are defined, rather than in the kernel. Each is
 * composed where content is, after the kernel's slots.
 */
declare module "../contributions.js" {
  interface Contributions {
    /** What the writing assistant offers (`defineAssistAction`). */
    readonly assistActions?: readonly AssistActionDefinition[];
    /** What a content or catalogue list may be filtered by (`defineFilter`). */
    readonly contentFilters?: readonly FilterDefinition[];
    /** What the sitemap lists (`defineSitemapContributor`). */
    readonly sitemap?: readonly SitemapContributor[];
  }
}

/** The fixture module fills every slot but `models` there (M72 T72.10). */
const FROM_OUTSIDE = "test/contract/extension-slots.test.ts";

export const CONTENT_SLOTS: readonly DeclaredSlot[] = [
  declareSlot<AssistActionDefinition>({
    slot: "assistActions",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineAssistAction(entry),
    // What an action may send reads no column the personal-data map reaches a
    // person through (D45.4), against every known model's classification.
    check: (entries, _units, known) => {
      if (entries.length > 0) assertReadableColumnsHoldNoPersonalData(governanceOf(known).classify);
    },
    info: {
      definedIn: "src/services/assist/define.ts",
      entry: "AssistActionDefinition",
      task: "M72 T72.2",
      contractTest: "test/contract/back-office-slots.test.ts",
      fromOutside: FROM_OUTSIDE,
    },
  }),
  declareSlot<FilterDefinition>({
    slot: "contentFilters",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineFilter(entry),
    info: {
      definedIn: "src/services/content/filters/define.ts",
      entry: "FilterDefinition",
      task: "M72 T72.3",
      contractTest: "test/contract/domain-slots.test.ts",
      fromOutside: FROM_OUTSIDE,
    },
  }),
  declareSlot<SitemapContributor>({
    slot: "sitemap",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineSitemapContributor(entry),
    info: {
      definedIn: "src/services/seo/sitemap/define.ts",
      entry: "SitemapContributor",
      task: "M72 T72.3",
      contractTest: "test/contract/domain-slots.test.ts",
      fromOutside: FROM_OUTSIDE,
    },
  }),
];
