/**
 * What a Persian message may hold in Latin letters (#221).
 *
 * A Persian reader should meet no English sentence and no English word left
 * untranslated. What stays in Latin is what the reader types or reads as it
 * stands: a placeholder, a literal in backticks or quotes, a web address, a
 * technical token (a dotted path, a snake_case or CamelCase name, an ALL-CAPS
 * code or acronym, anything with a digit), and the few words of
 * {@link WORDS_THAT_STAY}. The catalogue test holds every Persian message to it.
 */

/** Plain lower-case words a Persian message keeps as they are. Short, on purpose. */
export const WORDS_THAT_STAY: ReadonlySet<string> = new Set([
  // URL schemes, as a reader sees them in an address.
  "http",
  "https",
  "mailto",
]);

/** Persian letters, the Arabic block's. */
const PERSIAN = /[\u0600-\u06FF]/;

/** The text a reader meets as prose: placeholders, literals, quotes and addresses taken out. */
function prose(message: string): string {
  return (
    message
      // A placeholder stands for a value: "0" keeps a path it sits in one token.
      .replace(/\{\{?\w+\}?\}/g, "0")
      .replace(/%s/g, " ")
      .replace(/`[^`]*`/g, " ")
      .replace(/«[^»]*»/g, " ")
      .replace(/"[^"]*"/g, " ")
      .replace(/[a-z]+:\/\/\S*/gi, " ")
      .replace(/<[^>]+>/g, " ")
  );
}

/** Whether a Latin token is technical: a path, a code, an acronym, a name with case or digits. */
function isTechnical(token: string): boolean {
  return /[._:/=\[\]@0-9\-]/.test(token) || /[A-Z]/.test(token);
}

/**
 * Why a Persian message is not Persian enough, or null when it is: no Persian
 * at all, or a plain English word outside what may stay.
 */
export function persianProblem(message: string): string | null {
  const text = prose(message);
  const latin = text.match(/[A-Za-z][A-Za-z0-9._:/=\[\]@\-]*/g) ?? [];
  if (!PERSIAN.test(text) && latin.length > 0) return "no Persian in it";
  const words = latin
    .map((token) => token.replace(/[.:\-]+$/, ""))
    .filter((token) => !isTechnical(token) && !WORDS_THAT_STAY.has(token));
  return words.length > 0 ? `English left in it: ${[...new Set(words)].join(", ")}` : null;
}
