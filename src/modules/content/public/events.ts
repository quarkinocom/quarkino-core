import { defineDomainEvent } from "../../../services/events/define.js";

/**
 * The facts content states (M76 T76.3). Part of content's public entry: a
 * module imports an event from here to type its handler, and nothing else.
 */

export interface EntryPublishedPayload {
  readonly entryId: string;
  readonly organizationId: string;
  /** The entry was live already and was published again; its date did not move. */
  readonly republished: boolean;
}

/**
 * An entry was published, by an editor or by its schedule. Written with the
 * row's status, at the one place that writes it. A handler reads the entry by
 * id: it may be a draft again by the time the delivery runs.
 */
export const ENTRY_PUBLISHED = defineDomainEvent<EntryPublishedPayload>({
  key: "content.entry.published",
  since: "1.0.0",
  contractTest: "test/integration/domain-event-emitters.test.ts",
  description: "An entry was published, by an editor or by its schedule.",
  schema: {
    type: "object",
    required: ["entryId", "organizationId", "republished"],
    additionalProperties: false,
    properties: {
      entryId: { type: "string", minLength: 1, maxLength: 64 },
      organizationId: { type: "string", minLength: 1, maxLength: 64 },
      republished: { type: "boolean" },
    },
  },
});
