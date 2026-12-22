/**
 * A conservative check on a regular expression an OPERATOR wrote, run on text the
 * PUBLIC sends (#146).
 *
 * JavaScript's engine backtracks, so `^(a+)+$` against `aaaa…!` takes time that
 * doubles with every character and stalls the event loop for everybody. This
 * refuses the shapes that cause it. It is deliberately stricter than needed: a
 * pattern it refuses can nearly always be written without the shape, and one it
 * accepted by mistake is an outage.
 *
 * Refused:
 * - a quantified group whose body holds a quantifier (`(a+)+`, `(a*)*`, `(a{2,})+`);
 * - a quantified group whose body holds an alternation (`(a|a)*`, `(a|ab)+`);
 * - a back-reference (`\1`, `\k<name>`), whose cost is not bounded by the pattern.
 *
 * Not refused: a long run of plain quantifiers (`a*a*a*`), whose cost is
 * polynomial and bounded by the input cap the caller applies (see
 * {@link DEFAULT_MAX_INPUT}).
 *
 * The redirect-path syntax (`services/seo/redirect-pattern.ts`) is not a regular
 * expression and refuses every metacharacter outright, so it has no shape check
 * to share; this is the one for patterns that are regular expressions.
 */

/** The longest value a caller should test a pattern against when its field sets no maximum. */
export const DEFAULT_MAX_INPUT = 1000;

const isQuantifierAt = (source: string, i: number): boolean => {
  const c = source[i];
  if (c === "*" || c === "+" || c === "?") return true;
  return c === "{" && /^\{\d+(,\d*)?\}/.test(source.slice(i));
};

/** Whether the expression is free of the catastrophic shapes. */
export function isSafeRegexSource(source: string): boolean {
  if (/\\[1-9]|\\k</.test(source)) return false;
  // One frame per open group: did its body hold a quantifier, did it hold a `|`.
  const stack: { quantifier: boolean; alternation: boolean }[] = [];
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === "\\") {
      i++;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      continue;
    }
    if (c === "[") {
      inClass = true;
    } else if (c === "(") {
      stack.push({ quantifier: false, alternation: false });
    } else if (c === ")") {
      const frame = stack.pop();
      const next = i + 1;
      if (frame && isQuantifierAt(source, next)) {
        // `(?:ab)?` is a single optional step; any other quantifier repeats.
        const repeats = source[next] !== "?";
        if (repeats && (frame.quantifier || frame.alternation)) return false;
        if (!repeats && frame.quantifier && frame.alternation) return false;
      }
      const parent = stack[stack.length - 1];
      if (parent && frame) {
        parent.quantifier ||= frame.quantifier;
        parent.alternation ||= frame.alternation;
      }
    } else if (c === "|") {
      const top = stack[stack.length - 1];
      if (top) top.alternation = true;
    } else if (isQuantifierAt(source, i) && c !== "?") {
      const top = stack[stack.length - 1];
      if (top) top.quantifier = true;
    }
  }
  return true;
}
