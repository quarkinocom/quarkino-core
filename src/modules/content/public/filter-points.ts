import { defineRefusalPoint, type Refusal } from "../../../services/value-filters/define.js";

/**
 * Where a module may refuse what content is about to do (M76 T76.4). Part of
 * content's public entry: a module outside the core imports these to type its
 * handlers, and nothing else of content's.
 */

export interface EntryPublishContext {
  readonly entryId: string;
  readonly contentTypeKey: string;
  readonly locale: string;
  readonly slug: string;
  readonly title: string;
  readonly data: Readonly<Record<string, unknown>>;
  /** The entry is live already, and is being published again. */
  readonly alreadyPublished: boolean;
  readonly organizationId: string;
}

/**
 * An entry about to be published, by an editor or by its schedule, after
 * content's own checks. A refusal leaves it a draft: the editor is answered
 * with the message key, localised; a schedule is skipped and the operator is
 * told, as for content's own refusals.
 */
export const ENTRY_BEFORE_PUBLISH = defineRefusalPoint<EntryPublishContext>({
  id: "content.entry.beforePublish",
  since: "1.0.0",
  contractTest: "test/contract/value-filter-slots.test.ts",
  description:
    "Refuse an entry being published, with a catalogue message key. Runs at every door that publishes.",
});

export type { Refusal };
