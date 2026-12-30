/**
 * The CSS an SVG may keep, in a presentation attribute, a `style` or a `<style>`.
 *
 * The check is on the text as a whole and knows no context: every `name(` in
 * it has to be a function named here, and a `url(` may only point inside the
 * document. A name in a string or a selector is held to the same, which refuses
 * a little too much and cannot be argued with by a parser that reads the text
 * another way. A backslash is refused outright, because CSS lets one spell any
 * character (`u\72l(`).
 */

const FUNCTIONS: ReadonlySet<string> = new Set(
  `rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark var calc min max clamp
   matrix matrix3d translate translatex translatey translatez translate3d scale scalex scaley
   scalez scale3d rotate rotatex rotatey rotatez rotate3d skew skewx skewy perspective
   cubic-bezier steps linear blur brightness contrast drop-shadow grayscale hue-rotate invert
   opacity saturate sepia inset circle ellipse polygon path
   not is where nth-child nth-last-child nth-of-type nth-last-of-type`.split(/\s+/),
);
const AT_RULES: ReadonlySet<string> = new Set([
  "media",
  "supports",
  "keyframes",
  "-webkit-keyframes",
  "layer",
]);

const LOCAL_URL = /^url\(\s*(?:"#[^"'()<>\s]+"|'#[^"'()<>\s]+'|#[^"'()<>\s]+)\s*\)/i;
const NAME_CHARACTER = /[\w-]/;

export function isSafeSvgValue(value: string): boolean {
  if (value.includes("\\") || value.includes("/*") || value.includes("@")) return false;
  for (let at = value.indexOf("("); at >= 0; at = value.indexOf("(", at + 1)) {
    // Read backwards from the bracket, so a long run of letters is walked once.
    let start = at;
    while (start > 0 && NAME_CHARACTER.test(value[start - 1]!)) start -= 1;
    const name = value.slice(start, at).toLowerCase();
    if (name === "url") {
      if (!LOCAL_URL.test(value.slice(start))) return false;
    } else if (name !== "" && !FUNCTIONS.has(name)) return false;
  }
  return true;
}

/** Without its comments; null where one never ends. */
function withoutComments(css: string): string | null {
  let out = "";
  let at = 0;
  for (;;) {
    const open = css.indexOf("/*", at);
    if (open < 0) return out + css.slice(at);
    const close = css.indexOf("*/", open + 2);
    if (close < 0) return null;
    // A space, as CSS reads it: two halves of a name do not join up.
    out += `${css.slice(at, open)} `;
    at = close + 2;
  }
}

/** Where a statement ends: its `;`, outside quotes and brackets. */
function endOfStatement(css: string, from: number): number {
  let quote = "";
  let depth = 0;
  for (let at = from; at < css.length; at++) {
    const char = css[at]!;
    if (quote !== "") {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === ";" && depth <= 0) return at;
  }
  return -1;
}

/** Without the rules that fetch something; null where one never ends or another rule is not allowed. */
function withoutFetchingRules(css: string): string | null {
  let out = "";
  let at = 0;
  for (;;) {
    const open = css.indexOf("@", at);
    if (open < 0) return out + css.slice(at);
    let end = open + 1;
    while (end < css.length && NAME_CHARACTER.test(css[end]!)) end += 1;
    const name = css.slice(open + 1, end).toLowerCase();
    out += css.slice(at, open);
    if (name === "import" || name === "charset" || name === "font-face") {
      const close = name === "font-face" ? css.indexOf("}", end) : endOfStatement(css, end);
      if (close < 0) return null;
      at = close + 1;
    } else if (AT_RULES.has(name)) {
      out += css.slice(open, end);
      at = end;
    } else return null;
  }
}

/**
 * A `<style>`'s text, or null where it cannot be kept.
 *
 * What a drawing tool commonly writes beside the colours is taken out first:
 * an `@import` or an `@font-face` that fetches a font. The check above then
 * reads what is LEFT, so a mistake in the taking out refuses the stylesheet
 * rather than letting something through.
 */
export function safeStylesheet(css: string): string | null {
  const plain = withoutComments(css.replaceAll("<!--", " ").replaceAll("-->", " "));
  const left = plain === null ? null : withoutFetchingRules(plain)?.trim();
  if (!left) return null;
  const names = [...left.matchAll(/@([\w-]*)/g)].map((match) => match[1]!.toLowerCase());
  if (names.some((name) => !AT_RULES.has(name))) return null;
  return isSafeSvgValue(left.replaceAll("@", " ")) ? left : null;
}
