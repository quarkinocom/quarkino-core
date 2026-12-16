/**
 * Pseudo-localization (M27 T27.12 / IDEA-27.5) — the standing safety net for the
 * "nothing user-facing hardcoded" guarantee. `en-XA` is a SYNTHETIC locale: not
 * a stored translation but the `en` catalog run through {@link pseudoize}, which
 * brackets and accents every letter (`Bad request.` → `[!!Ḃàđ řéqûéšt.!!]`).
 *
 * A QA pass in `en-XA` makes any un-keyed string visually obvious: anything that
 * comes back plain/unbracketed is a hardcoded leak that never went through the
 * catalog. It is dev/test-only — never available in production — so it can never
 * reach a real customer.
 */

/** The synthetic pseudo-locale code. */
export const PSEUDO_LOCALE = "en-XA";

/** Pseudo-localization is a QA aid — available everywhere EXCEPT production. */
export function isPseudoLocaleEnabled(): boolean {
  return process.env.NODE_ENV !== "production";
}

/** Whether a code is the pseudo-locale AND it is currently enabled. */
export function isActivePseudoLocale(code: string): boolean {
  return code === PSEUDO_LOCALE && isPseudoLocaleEnabled();
}

// Per-letter accent map — enough visual distortion to be unmistakable while
// staying readable (so a QA pass can still verify the copy is the right string).
const ACCENTS: Record<string, string> = {
  a: "à",
  b: "ḃ",
  c: "ç",
  d: "đ",
  e: "é",
  f: "ḟ",
  g: "ǧ",
  h: "ĥ",
  i: "í",
  j: "ĵ",
  k: "ķ",
  l: "ļ",
  m: "ṁ",
  n: "ñ",
  o: "ö",
  p: "ṗ",
  q: "q",
  r: "ř",
  s: "š",
  t: "ť",
  u: "û",
  v: "ṽ",
  w: "ŵ",
  x: "ẋ",
  y: "ý",
  z: "ž",
  A: "Á",
  B: "Ḃ",
  C: "Ç",
  D: "Đ",
  E: "É",
  F: "Ḟ",
  G: "Ǧ",
  H: "Ĥ",
  I: "Í",
  J: "Ĵ",
  K: "Ķ",
  L: "Ļ",
  M: "Ṁ",
  N: "Ñ",
  O: "Ö",
  P: "Ṗ",
  Q: "Q",
  R: "Ř",
  S: "Š",
  T: "Ť",
  U: "Û",
  V: "Ṽ",
  W: "Ŵ",
  X: "Ẋ",
  Y: "Ý",
  Z: "Ž",
};

/**
 * Bracket + accent a template, preserving `{param}` placeholders untouched so
 * interpolation still works. Only Latin letters OUTSIDE `{…}` are accented;
 * digits, punctuation, and placeholder names are left as-is.
 */
export function pseudoize(template: string): string {
  let out = "";
  let inPlaceholder = false;
  for (const ch of template) {
    if (ch === "{") inPlaceholder = true;
    else if (ch === "}") inPlaceholder = false;
    out += inPlaceholder ? ch : (ACCENTS[ch] ?? ch);
  }
  return `[!!${out}!!]`;
}
