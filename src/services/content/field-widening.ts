/**
 * Which field-type changes lose nothing, and what each costs to perform (#1089,
 * §6.13 A).
 *
 * ## Why a declared table and not a rule
 *
 * `assertDeclarationMayMove` refuses EVERY type change while entries hold
 * values, and its own comment says why the exception was deferred rather than
 * guessed:
 *
 * > a table that is wrong in one row corrupts silently in exactly the way this
 * > guard exists to prevent … A refusal is reversible by a person; a wrong
 * > widening is reversible by nobody.
 *
 * That sets the bar for this file. §6.13 weighed a `force` flag (B) and leaving
 * it refused (C): B hands an operator a decision they cannot evaluate — "3
 * entries will lose values" is not something a person can check field by field
 * — and C refuses work that loses nothing. A is conservative, testable in both
 * directions, and grows by one row when somebody needs a pair it does not have.
 *
 * **A short table is the design, not an incompleteness.** Every row here is one
 * somebody can read the reasoning for and check against the two type
 * definitions it names.
 *
 * ## What "lossless" has to mean
 *
 * Not "the column accepts it". Three things must hold, and a row that satisfies
 * only the first is the silent corruption this guard exists to stop:
 *
 *  1. every stored value is representable in the new type, after this table's
 *     own migration if it declares one;
 *  2. the new type's `validate` ACCEPTS what the migration produces — asserted
 *     by reading the values back after the conversion, never assumed;
 *  3. the value still MEANS the same thing to a reader and to an editor.
 *
 * (3) is what excludes the pairs below, and it is the one a schema check cannot
 * see.
 */

/** A stored value, rewritten for the new type. `null` means "leave it alone". */
export type ValueMigration = ((value: unknown) => unknown) | null;

export interface Widening {
  from: string;
  to: string;
  /** Why this loses nothing — the sentence a reviewer checks the pair against. */
  reason: string;
  /** How each stored value is rewritten, or `null` when the shape is unchanged. */
  migrate: ValueMigration;
}

export const LOSSLESS_WIDENINGS: readonly Widening[] = [
  {
    from: "TEXT",
    to: "TEXTAREA",
    reason:
      "The same type twice. Both are `stringType(key, label, trim: true)` in " +
      '`simple.types.ts`: same `kind: "string"`, same `valueSchema`, same trimming, same ' +
      "length bounds read from the same config keys. The ONLY difference is the editor control " +
      "— one line or several — so no stored value changes, and none can fail the new " +
      "validator that did not already fail the old one.",
    migrate: null,
  },
  {
    from: "SELECT",
    to: "MULTISELECT",
    reason:
      "One chosen option becomes a list of one. `select` stores the option KEY as a string and " +
      "`multiselect` stores an array of those same keys, validated against the same " +
      '`config.options` — which this change does not touch. A stored `"bags"` is not a valid ' +
      "multiselect value as it stands, so the row carries a migration; with it, every value " +
      "that passed `select`'s validator passes `multiselect`'s, because it is the same " +
      "membership test over the same option list.",
    migrate: (value) => (value === null || value === undefined ? value : [value]),
  },
];

/**
 * Pairs deliberately NOT here, and why — so the next reader does not re-derive
 * them, and does not read the table's shortness as an oversight.
 *
 * · **TEXT → RICHTEXT.** The column accepts it and the meaning changes. A
 *   stored `A < B` is text today and broken markup tomorrow; `richtext` stores
 *   raw and does not trim, and its translatability is `rich_text`, which sends
 *   text NODES rather than the string. Condition (3), failed.
 *
 * · **TEXTAREA → TEXT.** A narrowing dressed as a rename: the same storage, but
 *   a value with newlines in a single-line control is one save away from losing
 *   them.
 *
 * · **IMAGE → GALLERY.** Structurally the same widening as SELECT →
 *   MULTISELECT, and not verified end to end: a gallery drives
 *   `syncEntryAttachments`, so the attachment mirror would have to be
 *   re-derived for every converted entry, and `config.assetKind` becomes
 *   required. Omitted because it could not be asserted here, which is the only
 *   honest reason to omit a pair.
 *
 * · **NUMBER → TEXT.** `String(raw)` never fails, and sorting, filtering and
 *   every numeric comparison change meaning underneath the stored values.
 *   (The breakdown's `INTEGER → DECIMAL` example has no counterpart here: this
 *   vocabulary has one `NUMBER` type, not two.)
 */
export function widening(from: string, to: string): Widening | undefined {
  return LOSSLESS_WIDENINGS.find((row) => row.from === from && row.to === to);
}
