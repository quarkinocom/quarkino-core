/**
 * Who may read an entry, as a module that hangs its own rows on entries asks
 * it (F-054, F-055). Part of content's public entry: comments, reviews, cases
 * and the saved list read an entry through the same gate the entry's own page
 * uses, rather than through content's repository and the membership rules
 * underneath it.
 */
export {
  ANONYMOUS_READER,
  GUEST_GATE,
  entryReaderGate,
  findReadableEntry,
  listPublishedEntries,
  type EntryReader,
  type EntryReaderGate,
} from "../../../services/content/content-read.service.js";
/** An entry of any type as a list shows it: its type, its address and its picture. */
export {
  LISTED_ENTRY_SELECT,
  featuredAssetId,
  listedEntriesOf,
  type ListedEntryRow,
} from "../../../services/content/entry-listing.js";
/** Where entries live on the site, as the sitemap states it. */
export { entryPathsOf } from "../../../services/seo/composed-address.js";
