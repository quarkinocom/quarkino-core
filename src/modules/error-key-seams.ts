/**
 * The places a module hands the core an error key as DATA, for the core to
 * throw (#1419).
 *
 * A refusal a value filter returns, a guard's `reasonKey`, the key passed to
 * `tooManyRequests`: the core throws it, and no type says which keys those
 * are, so the scan that writes the lists of error keys cannot read them. The
 * core names each such throw site in `scripts/error-keys/declared.ts`, with the
 * seam it belongs to. A module outside the core lists the keys it hands over in
 * `error-keys.declared.ts` beside its `module.ts`, by seam, and
 * `npm run gen:error-keys` puts them in the module's own list with the status
 * and code of the site that throws them. A fork edits no file of the core's to
 * do it (D80.6).
 *
 * Each name is what a module author touches: the id of a refusal point, the
 * slot a guard is contributed to, the helper called.
 */
export const ERROR_KEY_SEAMS = [
  "content.entry.beforePublish",
  "commerce.cartLine.validate",
  "orderEffects.guard",
  "claimEffects.guard",
  "tooManyRequests",
] as const;

export type ErrorKeySeam = (typeof ERROR_KEY_SEAMS)[number];

/**
 * What a module's `error-keys.declared.ts` exports as `DECLARED_ERROR_KEYS`:
 * for each seam it hands keys through, the keys. Each is held to the rules of
 * a key the module throws itself: a message in its catalogues, and a namespace
 * the module owns.
 */
export type DeclaredErrorKeys = Readonly<Partial<Record<ErrorKeySeam, readonly string[]>>>;
