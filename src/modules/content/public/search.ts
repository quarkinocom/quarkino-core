import { defineDecoratable } from "../../../services/decoration/define.js";
import { defineStrategySlot } from "../../../services/strategies/define.js";
import type { EntryReaderGate } from "./readers.js";

/**
 * Search, as a module may answer it or wrap it (M76 T76.6). Part of content's
 * public entry: an engine outside the core implements `SearchProvider`, and a
 * decorator wraps `SearchCall`, from these types alone.
 */

/** What a provider is asked. */
export interface SearchQuery {
  /** What the reader typed, trimmed. Never empty: the core refuses an empty query first. */
  readonly text: string;
  readonly locale: string;
  /** Only these content types, or every searchable one when null. */
  readonly typeKeys: readonly string[] | null;
  readonly skip: number;
  readonly take: number;
  /**
   * 🔒 Who is searching. An entry their gate refuses is neither returned nor
   * counted in `total`: search is one of the two places gated content leaks
   * (M48 T48.2b). `sql(alias)` is the gate for an engine that reads this
   * database, `allows(entry)` for one that has the entry in hand, and
   * `heldFrom(organizationId)` what they hold there, for one that keeps an index
   * of its own: a membership of one shop opens nothing of another's, and an
   * entry has dates as well as a key (#336).
   */
  readonly reader: EntryReaderGate;
  /** 🔒 Only this organisation's entries, or the whole instance when null (#1106). */
  readonly storefront: string | null;
}

export interface SearchHit {
  readonly kind: "entry" | "term";
  /** The content type's key (an entry) or the taxonomy's (a term). */
  readonly type: string;
  readonly slug: string;
  readonly title: string;
  /** The public path, which the core prefixes with the storefront's address. */
  readonly path: string;
  readonly snippet: string;
  readonly score: number;
}

export interface SearchPage {
  readonly hits: readonly SearchHit[];
  /** Every match the reader may see, not only this page's. */
  readonly total: number;
}

export type SearchCall = (query: SearchQuery) => Promise<SearchPage>;

/** An engine answering the public search. */
export interface SearchProvider {
  search: SearchCall;
}

/**
 * The engine behind `GET /search`. Content ships PostgreSQL full-text search as
 * `postgres`; the `search_provider` setting names another, and while no enabled
 * module contributes that one, `postgres` answers and a warning is logged.
 */
export const SEARCH_PROVIDERS = defineStrategySlot<SearchProvider>({
  id: "content.search.provider",
  since: "1.0.0",
  contractTest: "test/contract/strategy-slots.test.ts",
  description: "The engine that answers the public search. The search_provider setting chooses.",
  defaultKey: "postgres",
  implements: (candidate) =>
    typeof candidate === "object" &&
    candidate !== null &&
    typeof (candidate as { search?: unknown }).search === "function",
});

/**
 * The call to the chosen engine, which a module may wrap: expand the text
 * with synonyms, record what was searched, re-rank the hits. It must call the
 * engine it wraps (`assertDecoratorCallsInner`).
 */
export const SEARCH_RUN = defineDecoratable<SearchCall>({
  id: "content.search.run",
  since: "1.0.0",
  contractTest: "test/contract/strategy-slots.test.ts",
  description: "The call to the chosen search engine. A decorator calls the engine it wraps.",
});
