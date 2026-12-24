import { defineDomainEvent } from "../../../services/events/define.js";

/**
 * The facts content states (M76 T76.3). Part of content's public entry: a
 * module imports an event from here to type its handler, and nothing else.
 *
 * The entry events also tell a receiver which page moved: the entry's type key,
 * slug and locale, the address a storefront builds its page from, so it can
 * rebuild that page without asking the API which entry an id is. An id-to-slug
 * read is never offered publicly instead: it would let anybody walk the ids.
 */

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;
// Bounded, as every payload string is, and wider than any the columns are
// written with: a payload its schema refuses fails the write that states it.
const TYPE_KEY = { type: "string", minLength: 1, maxLength: 191 } as const;
const SLUG = { type: "string", minLength: 1, maxLength: 2048 } as const;
const LOCALE = { type: "string", minLength: 1, maxLength: 35 } as const;

/** Where an entry's page is: what every entry event but the first carries. */
export interface EntryAddress {
  readonly entryId: string;
  readonly organizationId: string;
  /** The key of the entry's content type, as its public path names it. */
  readonly typeKey: string;
  readonly slug: string;
  /**
   * The entry's language. Not `locale`: the payload guard refuses a field named
   * as a person's column is, and a person's `locale` is personal elsewhere.
   */
  readonly entryLocale: string;
}

const ADDRESS_PROPERTIES = {
  entryId: ID,
  organizationId: ID,
  typeKey: TYPE_KEY,
  slug: SLUG,
  entryLocale: LOCALE,
} as const;

export interface EntryPublishedPayload {
  readonly entryId: string;
  readonly organizationId: string;
  /** The entry was live already and was published again; its date did not move. */
  readonly republished: boolean;
  /**
   * Its address. Sent on every event stated since they were added, and not
   * required: a delivery sent again carries the payload stored when it was
   * first made, which may be older than they are.
   */
  readonly typeKey?: string;
  readonly slug?: string;
  readonly entryLocale?: string;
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
    properties: { ...ADDRESS_PROPERTIES, republished: { type: "boolean" } },
  },
});

/**
 * A live entry went back to draft, by an editor or by its schedule. Written
 * with the status, at the one place that writes it. Its page is gone.
 */
export const ENTRY_UNPUBLISHED = defineDomainEvent<EntryAddress>({
  key: "content.entry.unpublished",
  since: "1.0.0",
  contractTest: "test/integration/content-webhook-events.test.ts",
  description: "A published entry went back to draft, by an editor or by its schedule.",
  schema: {
    type: "object",
    required: ["entryId", "organizationId", "typeKey", "slug", "entryLocale"],
    additionalProperties: false,
    properties: ADDRESS_PROPERTIES,
  },
});

/**
 * A published entry was moved to the trash, so its page is gone. Stated only
 * for an entry that was live when it was trashed: a draft has no page to take
 * down, and its address is not told to a receiver.
 */
export const ENTRY_DELETED = defineDomainEvent<EntryAddress>({
  key: "content.entry.deleted",
  since: "1.0.0",
  contractTest: "test/integration/content-webhook-events.test.ts",
  description: "A published entry was moved to the trash; its page is gone.",
  schema: {
    type: "object",
    required: ["entryId", "organizationId", "typeKey", "slug", "entryLocale"],
    additionalProperties: false,
    properties: ADDRESS_PROPERTIES,
  },
});

export interface EntryUpdatedPayload extends EntryAddress {
  /** The slug before the save, when the save changed it: the old page to drop. */
  readonly previousSlug?: string;
}

/**
 * An editor saved a published entry: its page shows something new. Stated with
 * the save, and only for an entry that was live before or after it; a draft's
 * saves are not told. A publish is `content.entry.published`, not this.
 */
export const ENTRY_UPDATED = defineDomainEvent<EntryUpdatedPayload>({
  key: "content.entry.updated",
  since: "1.0.0",
  contractTest: "test/integration/content-webhook-events.test.ts",
  description: "An editor saved a published entry; previousSlug says when its slug changed.",
  schema: {
    type: "object",
    required: ["entryId", "organizationId", "typeKey", "slug", "entryLocale"],
    additionalProperties: false,
    properties: { ...ADDRESS_PROPERTIES, previousSlug: SLUG },
  },
});

export interface CollectionChangedPayload {
  readonly collectionId: string;
  /** The key a storefront reads the collection by (`homepage-rail`). */
  readonly key: string;
  readonly organizationId: string;
  /** What changed: the collection itself, or which members it holds and in what order. */
  readonly change: "created" | "updated" | "deleted" | "items";
}

/**
 * A hand-picked collection changed: made, renamed, deleted, or a member added,
 * removed or moved. Written in the transaction of the change, so a rail is
 * rebuilt exactly when what it shows moved. A member's own edits are its
 * entry's events, not this one.
 */
export const COLLECTION_CHANGED = defineDomainEvent<CollectionChangedPayload>({
  key: "content.collection.changed",
  since: "1.0.0",
  contractTest: "test/integration/content-webhook-events.test.ts",
  description: "A hand-picked collection was made, changed or deleted, or its members moved.",
  schema: {
    type: "object",
    required: ["collectionId", "key", "organizationId", "change"],
    additionalProperties: false,
    properties: {
      collectionId: ID,
      key: TYPE_KEY,
      organizationId: ID,
      change: { type: "string", enum: ["created", "updated", "deleted", "items"], maxLength: 7 },
    },
  },
});

/*
 * Taxonomies, their terms and the menus are the instance's, shared by every
 * organisation (their models are global), so their events carry no
 * `organizationId`: they are every shop's.
 */

export interface TaxonomyChangedPayload {
  readonly taxonomyId: string;
  readonly key: string;
  /** The vocabulary itself, or the order of the terms under one parent. */
  readonly change: "created" | "updated" | "deleted" | "reordered";
}

/**
 * A taxonomy was made, changed or deleted, or its terms were put in a new
 * order. A term's own change is `content.term.changed`.
 */
export const TAXONOMY_CHANGED = defineDomainEvent<TaxonomyChangedPayload>({
  key: "content.taxonomy.changed",
  since: "1.0.0",
  contractTest: "test/integration/content-webhook-events.test.ts",
  description:
    "A taxonomy was made, changed or deleted, or its terms were reordered. A taxonomy is the instance's own, so the payload names no organizationId.",
  schema: {
    type: "object",
    required: ["taxonomyId", "key", "change"],
    additionalProperties: false,
    properties: {
      taxonomyId: ID,
      key: TYPE_KEY,
      change: {
        type: "string",
        enum: ["created", "updated", "deleted", "reordered"],
        maxLength: 9,
      },
    },
  },
});

export interface TermChangedPayload {
  readonly termId: string;
  readonly taxonomyKey: string;
  /** The term's slug, as its page's path names it. */
  readonly slug: string;
  /** The slug before the change, when it changed: the old page to drop. */
  readonly previousSlug?: string;
  /** A move under another parent is `updated`. A delete takes the term's subtree with it. */
  readonly change: "created" | "updated" | "deleted";
}

/** A term was made, changed, moved or deleted. Written in the transaction of the change. */
export const TERM_CHANGED = defineDomainEvent<TermChangedPayload>({
  key: "content.term.changed",
  since: "1.0.0",
  contractTest: "test/integration/content-webhook-events.test.ts",
  description:
    "A term was made, changed, moved or deleted; previousSlug says when its slug changed. A term is the instance's own, so the payload names no organizationId.",
  schema: {
    type: "object",
    required: ["termId", "taxonomyKey", "slug", "change"],
    additionalProperties: false,
    properties: {
      termId: ID,
      taxonomyKey: TYPE_KEY,
      slug: SLUG,
      previousSlug: SLUG,
      change: { type: "string", enum: ["created", "updated", "deleted"], maxLength: 7 },
    },
  },
});

export interface MenuChangedPayload {
  readonly menuId: string;
  /** The key a storefront reads the menu by (`header`). */
  readonly slug: string;
  /** The menu itself, or its links: one added, changed, moved, removed or reordered. */
  readonly change: "created" | "updated" | "deleted" | "items";
}

/** A menu or one of its links changed. Written in the transaction of the change. */
export const MENU_CHANGED = defineDomainEvent<MenuChangedPayload>({
  key: "content.menu.changed",
  since: "1.0.0",
  contractTest: "test/integration/content-webhook-events.test.ts",
  description:
    "A menu was made, changed or deleted, or one of its links changed. A menu is the instance's own, so the payload names no organizationId.",
  schema: {
    type: "object",
    required: ["menuId", "slug", "change"],
    additionalProperties: false,
    properties: {
      menuId: ID,
      slug: SLUG,
      change: { type: "string", enum: ["created", "updated", "deleted", "items"], maxLength: 7 },
    },
  },
});
