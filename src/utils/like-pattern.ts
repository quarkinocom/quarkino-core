/**
 * Escape what `LIKE`/`ILIKE` reads inside a pattern (#1007).
 *
 * Prisma parameterises the VALUE of a `contains`, which stops SQL injection and
 * does nothing about `%` and `_` — they are not SQL syntax, they are pattern
 * syntax inside the string, so a parameter carries them straight through. A
 * search for `%` matched every row and a search for `a_c` matched `abc`.
 *
 * The backslash goes first, or it escapes the escapes.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}
