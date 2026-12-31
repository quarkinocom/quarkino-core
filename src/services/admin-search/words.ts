/**
 * Finding a thing by the words an operator would use for it, over a list small
 * enough to read whole: the settings, and the fields of the shop's own pages.
 * Records are searched by the database; these are matched here, because their
 * names live in the message catalogue and the translation store, one for each
 * language.
 */

/**
 * One spelling for the ways a word is typed: letter case, Arabic letters on a
 * Persian keyboard, vowel marks, and the digits of either script. A zero-width
 * joiner is taken out, so «وب‌هوک» and «وبهوک» are one word.
 */
export function foldWords(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u064B-\u0655\u0670\u0640\u200B-\u200F]/g, "")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ۀة]/g, "ه")
    .replace(/[آأإ]/g, "ا")
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** What a thing is found by: its names, best first, and the words around them. */
export interface Findable {
  names: readonly string[];
  words: readonly string[];
}

/**
 * How well `query` names the thing, lower being better, or null where a word of
 * it is nowhere in it. Every word has to begin a word of the thing, or stand
 * inside one when it is three letters or more.
 */
export function matchRank(query: string, thing: Findable): number | null {
  const wanted = foldWords(query);
  if (wanted === "") return null;
  const names = thing.names.map(foldWords);
  if (names.includes(wanted)) return 0;
  const asked = wanted.split(" ");
  const within = (texts: readonly string[]) =>
    asked.every((word) =>
      texts.some(
        (text) => ` ${text}`.includes(` ${word}`) || (word.length >= 3 && text.includes(word)),
      ),
    );
  if (names.some((name) => name.startsWith(wanted))) return 1;
  if (names.some((name) => within([name]))) return 2;
  return within([...names, ...thing.words.map(foldWords)]) ? 3 : null;
}

/** The things `query` names, best first and otherwise in the order given, at most `limit`. */
export function bestMatches<T>(
  query: string,
  things: readonly T[],
  describe: (thing: T) => Findable,
  limit: number,
): T[] {
  return things
    .map((thing) => ({ thing, rank: matchRank(query, describe(thing)) }))
    .filter((match): match is { thing: T; rank: number } => match.rank !== null)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ thing }) => thing);
}
