/**
 * Formula neutralisation, in both directions (M42 T42.1b AC3, T42.2f AC4).
 *
 * A spreadsheet treats a cell beginning with `=`, `+`, `-` or `@` as a formula,
 * and CSV inherits that the moment somebody double-clicks the file. So a
 * customer whose "company name" is `=cmd|'/c calc'!A0` attacks not the site but
 * whoever opens the export — which is why this runs on the way OUT as well as
 * on the way in. The value never executed here; it executes on an operator's
 * machine, after leaving.
 *
 * ## Why a REVERSIBLE escape rather than the usual prefix
 *
 * The standard advice is to prefix the cell with an apostrophe and stop
 * thinking about it. That is fine for a report nobody feeds back, and wrong
 * here: T42.3d AC1 requires a price export re-imported UNMODIFIED to change
 * nothing, and an escape that only goes one way turns every round trip into a
 * slow accumulation of apostrophes.
 *
 * So the pair below is exact. {@link neutralise} prefixes an apostrophe when
 * the value could be read as a formula — INCLUDING when it already starts with
 * an apostrophe, which is what makes the escape unambiguous — and
 * {@link denutralise} removes exactly the apostrophe that was added, never one
 * the operator typed. `'-5` round-trips to `'-5`; `-5` round-trips to `-5`.
 */

/**
 * The characters a spreadsheet reads as "this cell is an expression".
 *
 * Tab and carriage return are here for the reason the four obvious ones are:
 * Excel strips leading whitespace before deciding, so `\t=SUM(A1)` is a
 * formula with a tab in front of it.
 */
const FORMULA_LEADERS = new Set(["=", "+", "-", "@", "\t", "\r"]);

/** Would a spreadsheet read this text as a formula, or as our own escape? */
function needsGuard(value: string): boolean {
  const first = value[0];
  if (first === undefined) return false;
  return FORMULA_LEADERS.has(first) || first === "'";
}

/**
 * Make a cell safe to open. Reverses exactly under {@link denutralise}.
 *
 * Applies to TEXT only. A numeric cell carries a number, not a string, and
 * cannot be read as an expression by anything — prefixing one would turn a
 * figure into a label and is how a money column stops summing.
 */
export function neutralise(value: string): string {
  return needsGuard(value) ? `'${value}` : value;
}

/** Undo {@link neutralise}, and nothing else. */
export function denutralise(value: string): string {
  if (value[0] !== "'") return value;
  return needsGuard(value.slice(1)) ? value.slice(1) : value;
}
