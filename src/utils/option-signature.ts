/** A unit's option values, as stored. */
export type OptionValues = Readonly<Record<string, unknown>>;

/**
 * A stable identity for one combination of option values, stored on the unit
 * (`option_signature`) and held unique among a product's live units by the
 * database (M79 T79.2, D79.4).
 *
 * Keys are sorted, so `{size, colour}` and `{colour, size}` are one combination
 * rather than two — which is the whole point of deriving the key rather than
 * trusting insertion order from a JSON body. A string value is trimmed and in
 * NFC, so two spellings of one option are one; its case is kept, because the
 * option list declares it. The empty combination is `''`: a product has at
 * most one live unit with no options.
 *
 * The parts are joined by U+001F, the unit separator. It was U+0000 until the
 * signature had to be stored: Postgres holds no NUL in a `text`. (The
 * migration that backfilled the column wrote the same string in SQL; it was
 * folded into the baseline at the final squash, which carries no backfill.)
 */
export function optionSignature(values: OptionValues): string {
  return (
    Object.keys(values)
      // Byte order, as the migration's `COLLATE "C"`: a field key is ASCII.
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((key) => `${key}=${JSON.stringify(normalised(values[key]))}`)
      .join("\u001f")
  );
}

function normalised(value: unknown): unknown {
  return typeof value === "string" ? value.trim().normalize("NFC") : value;
}
