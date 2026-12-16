import { BadRequestError } from "../../../utils/app-error.js";
import { rowShapeViolation, type RowShapeViolation } from "./row-shapes.js";

/**
 * The two boundaries the layout model is only worth having if it keeps
 * (M46 T46.1a, D46.4).
 *
 * Pure — no database — so both are unit-testable against the values that break
 * them rather than only against the values that pass.
 */

/**
 * How deep a composition may nest (D46.1).
 *
 * One: row → column → block, and a block inside a column may not open a row.
 *
 * Zero would have deferred nesting entirely and lost the one case that actually
 * recurs — a column holding stacked blocks. Unbounded buys nothing and makes
 * the depth guard and the orphan test the hardest part of the milestone, for a
 * shape no editor has asked for. One is the depth that is worth having and
 * cheap to be certain about.
 *
 * Widening this is an application change and not a migration, which is
 * deliberate: `entry_rows.depth` is an integer and the database constrains only
 * that depth and parenthood agree, not what the maximum is.
 */
export const MAX_NESTING_DEPTH = 1;

/**
 * Refuse a row that would nest deeper than the cap, naming the depth.
 *
 * Named rather than failing on recursion (AC6): a stack overflow tells the
 * caller that something broke, and this tells them what the rule is. Checked at
 * the WRITE, because by assembly time the row exists and refusing to render it
 * would mean an editor with a page they cannot see and cannot fix.
 */
export function assertWithinNestingCap(depth: number): void {
  if (depth > MAX_NESTING_DEPTH) {
    throw new BadRequestError({
      messageKey: "layout.nesting_too_deep",
      params: { depth, max: MAX_NESTING_DEPTH },
    });
  }
}

/**
 * Words that mean presentation.
 *
 * Layout here is STRUCTURE: widths and ordering, never colours, spacing or
 * typography. The risk is not that somebody adds a theme system on purpose; it
 * is that one "just a background colour" field arrives, is obviously harmless,
 * and the next one has a precedent to point at. So the boundary is enforced by
 * a list rather than by a reviewer remembering the rule, in two places: here at
 * the write, and in `test/unit/layout-styling-boundary.test.ts`, which reads
 * the row and column models back out of the schema and fails NAMING any field
 * that matches.
 */
export const PRESENTATIONAL_KEY_PATTERN =
  /colou?r|background|font|margin|padding|spacing|shadow|breakpoint/i;

/**
 * Refuse a presentational key on a row or column, naming it.
 *
 * Named rather than counted, because the useful half of this refusal is telling
 * the caller which of their keys the model will not hold — an operator who
 * wanted a background has to be told where backgrounds live, not merely that
 * this is not the place.
 */
export function assertNoPresentationalKeys(input: Record<string, unknown>): void {
  for (const key of Object.keys(input)) {
    if (PRESENTATIONAL_KEY_PATTERN.test(key)) {
      throw new BadRequestError({ messageKey: "layout.styling_not_allowed", params: { key } });
    }
  }
}

/**
 * Refuse a row whose widths do not resolve on the grid, naming the row.
 *
 * Never repaired. A `6-6` row that arrives with three columns meant something,
 * and quietly turning it into a `4-4-4` would be this system inventing a page
 * nobody designed — which is worse than a refusal, because nobody finds out.
 */
export function assertRowResolves(rowId: string, shape: string, widths: readonly number[]): void {
  const violation = rowShapeViolation(shape, widths);
  if (violation) throw rowViolationError(rowId, violation);
}

function rowViolationError(rowId: string, violation: RowShapeViolation): BadRequestError {
  switch (violation.kind) {
    case "unknown_shape":
      return new BadRequestError({
        messageKey: "layout.shape_unknown",
        params: { rowId, shape: violation.shape },
      });
    case "column_count":
      return new BadRequestError({
        messageKey: "layout.row_column_count",
        params: {
          rowId,
          shape: violation.shape,
          expected: violation.expected,
          actual: violation.actual,
        },
      });
    case "column_width":
      return new BadRequestError({
        messageKey: "layout.row_column_width",
        params: {
          rowId,
          shape: violation.shape,
          index: violation.index,
          expected: violation.expected,
          actual: violation.actual,
        },
      });
  }
}
