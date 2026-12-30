import type { Prisma } from "../../../generated/prisma/client.js";
import type { ContentTypeWithFields } from "../../../repositories/content/content-type.repository.js";
import type {
  PublicEntryPrice,
  PublicVariant,
  PublicVariantOption,
} from "../../../services/content/content-view.js";
import { defineDecoratable } from "../../../services/decoration/define.js";

/**
 * Two calls content makes about an entry, which a module that keeps its own
 * rows beside an entry wraps (M79). Part of content's public entry: commerce
 * keeps a product's units and variants, and content names neither.
 *
 * Content's own part of both is nothing, so an instance without such a module
 * saves and reads an entry as it did. A decorator calls what it wraps
 * (`assertDecoratorCallsInner`).
 */

/** An entry whose row has just been written, inside the transaction that wrote it. */
export interface SavedEntry {
  /** The write's own transaction: what a decorator writes commits or rolls back with the entry. */
  readonly tx: Prisma.TransactionClient;
  readonly entryId: string;
  /** The row before the write; `null` where it was not there. */
  readonly before: { readonly data: Prisma.JsonValue } | null;
  readonly after: { readonly data: Prisma.JsonValue };
}

export type AfterEntrySave = (saved: SavedEntry) => Promise<void>;

/**
 * What follows an entry's update, before its transaction commits. Synchronous
 * and inside the write because what follows it is part of the same fact: an
 * operator editing a product's availability has moved its stock (M38 T38.1b),
 * and an event delivered after commit would be a window in which the page and
 * the stock disagree. A decorator's throw rolls the save back.
 */
export const ENTRY_AFTER_SAVE = defineDecoratable<AfterEntrySave>({
  id: "content.entry.afterSave",
  since: "1.0.0",
  contractTest: "test/contract/entry-points.test.ts",
  description:
    "What follows an entry's update, inside the transaction that wrote it. Content adds nothing; a module that keeps rows beside an entry brings them in line here, and its throw rolls the save back.",
});

/** The entry whose page is being read, and the reader it is read for. */
export interface EntryVariantsQuery {
  readonly entry: { readonly id: string; readonly data: Record<string, unknown> };
  readonly type: ContentTypeWithFields;
  readonly currency: string | null;
  readonly userId: string | null;
  readonly locale: string;
  /**
   * The origin a media URL in the answer is built on, as the page's own are
   * (#1347). Optional, so a query built before it existed is still one; a URL
   * built without it is relative to the media proxy.
   */
  readonly baseUrl?: string;
}

/** What an entry's page says of its variants: the options it varies by, and each variant. */
export interface EntryVariants {
  options: PublicVariantOption[];
  variants: PublicVariant[];
  /**
   * The most one order may take of a product without variants, where the
   * shop set a cap. Optional: an answer without it is one.
   */
  maxPerOrder?: number | null;
}

export type ReadEntryVariants = (query: EntryVariantsQuery) => Promise<EntryVariants | null>;

/**
 * The variants an entry's own page carries (M79 T79.6), asked for an entry that
 * has a price. Content knows of none and answers `null`, which leaves the page
 * without the two keys.
 */
export const ENTRY_VARIANTS_READ = defineDecoratable<ReadEntryVariants>({
  id: "content.entry.readVariants",
  since: "1.0.0",
  contractTest: "test/contract/entry-points.test.ts",
  description:
    "The options and variants an entry's page carries, asked for an entry that has a price. Content answers null; a module that sells an entry in variants answers them.",
});

/** Entries of any type a public list is showing, and the reader it is shown to. */
export interface EntryOffersQuery {
  readonly entries: readonly { readonly id: string; readonly typeKey: string }[];
  readonly userId: string | null;
  readonly locale: string;
}

/** A price as a card says it: an entry's own, less what the card says beside it. */
type CardPrice = Omit<PublicEntryPrice, "onSale">;

/** What a list says of an entry that is sold, as its card in the catalogue says it. */
export interface EntryOffer {
  price: CardPrice | null;
  priceFrom: CardPrice | null;
  pricesVary: boolean;
  availability: string | null;
}

export type ReadEntryOffers = (query: EntryOffersQuery) => Promise<ReadonlyMap<string, EntryOffer>>;

/**
 * The offers of the entries a curated list shows, asked once for the page and
 * never per entry. Content sells nothing and answers none, which leaves an
 * entry without the keys.
 */
export const ENTRY_OFFERS_READ = defineDecoratable<ReadEntryOffers>({
  id: "content.entry.readOffers",
  since: "1.0.0",
  contractTest: "test/contract/entry-points.test.ts",
  description:
    "The price and availability of the entries a curated list shows, by entry id, asked once for the page. Content answers none; a module that sells entries answers those it sells.",
});

export type { PublicVariant, PublicVariantOption };
