/**
 * The shortest text a trigram index holds anything for. Both the catalogue's
 * filters (content) and its search-box reads (commerce) ask the same question
 * of `text_search_normalise`, the database function both sides fold text with,
 * so the answer lives here, below both, rather than inside either.
 */
export const TRIGRAM_LENGTH = 3;

/**
 * Whether a catalogue search is too short for its trigram index: fewer than
 * three letters or digits once `text_search_normalise` has dropped the marks,
 * spaces, ZWNJ, tatweel and punctuation, so "a b" is two, as the index sees it.
 * Counted here rather than in SQL because the plan is chosen before a bound
 * value is read. Where the two counts could differ, a symbol the database
 * keeps, this counts fewer, which only sends a query to the slower, bounded
 * comparison.
 */
export function isShortSearch(value: string): boolean {
  const kept = value.normalize("NFD").match(/[\p{L}\p{N}]/gu) ?? [];
  return kept.filter((char) => char !== "\u0640").length < TRIGRAM_LENGTH;
}
