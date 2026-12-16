/**
 * What a PATCH leaves behind for one column (#819).
 *
 * `??` reads almost right and is the wrong operator: it falls back on `null` as
 * well as on `undefined`, so an explicit `null` — the caller asking to CLEAR —
 * is read as "the caller said nothing". The stored value survives, the endpoint
 * answers 200, and nothing anywhere says the request was ignored.
 *
 * It only matters where the request can actually carry a `null`, which on this
 * codebase means a column whose schema says `type: ["object", "null"]` or the
 * equivalent. Where the property cannot be null — an enum, a boolean, a
 * required string — `??` and this function agree on every input, and the sites
 * that keep `??` for that reason are listed in
 * `test/endpoint/_meta/patch-null-clears.test.ts` with the reason each is safe.
 */
export function patchedValue<T>(sent: T | null | undefined, stored: T | null): T | null {
  return sent === undefined ? stored : sent;
}
