/**
 * The shapes a row may take (M46 T46.1a, D46.1).
 *
 * Twelve columns, and a CLOSED list of the ways a row may divide them. An
 * editor picks `6-6`; they cannot compose `5-7`. That is the whole design, and
 * it is a narrower control than a column count: a grid is easy to widen and
 * very hard to narrow once editors have built pages on it, so the thing to
 * constrain is not how many columns exist but which combinations a row is
 * allowed to be.
 *
 * The product question behind it was whether a brand-led storefront wants a
 * general grid at all, given that a curated set of well-made blocks cannot look
 * wrong. This is the answer that keeps both: the grid is general enough to lay
 * out a marketing page, and closed enough that no arrangement in it renders
 * badly.
 *
 * ## Widths are responsive INTENT
 *
 * A width is the DESKTOP shape and nothing else. Where a `4-4-4` becomes three
 * stacked full-width blocks is the storefront's decision, and no pixel,
 * breakpoint or media query is stored server-side — which is why this file
 * holds integers out of twelve rather than anything that looks like CSS.
 *
 * ## Adding a shape
 *
 * Append an entry with the milestone that added it. Appending is safe: a page
 * built on an existing shape is unaffected. REMOVING one is not, and that is
 * the asymmetry `since` exists to make visible — an entry nobody can date is an
 * entry nobody can decide to retire.
 */

/** The grid every shape divides. Twelve, because it subdivides cleanly. */
export const GRID_COLUMNS = 12;

export interface RowShapeDefinition {
  /** The column widths, in order, in grid units. Must sum to {@link GRID_COLUMNS}. */
  readonly widths: readonly number[];
  /** The milestone that added this shape. Required — see "Adding a shape". */
  readonly since: string;
}

export const ROW_SHAPES = {
  "12": { widths: [12], since: "M46" },
  "6-6": { widths: [6, 6], since: "M46" },
  "4-4-4": { widths: [4, 4, 4], since: "M46" },
  "3-3-3-3": { widths: [3, 3, 3, 3], since: "M46" },
  "8-4": { widths: [8, 4], since: "M46" },
  "4-8": { widths: [4, 8], since: "M46" },
  "9-3": { widths: [9, 3], since: "M46" },
  "3-9": { widths: [3, 9], since: "M46" },
} as const satisfies Record<string, RowShapeDefinition>;

/** A key of {@link ROW_SHAPES} — the value stored in `entry_rows.shape`. */
export type RowShapeKey = keyof typeof ROW_SHAPES;

export const ROW_SHAPE_KEYS: readonly RowShapeKey[] = Object.keys(ROW_SHAPES) as RowShapeKey[];

/** The full-width shape every migrated flat block was wrapped in (T46.1c). */
export const FULL_WIDTH_SHAPE: RowShapeKey = "12";

export function isRowShape(value: string): value is RowShapeKey {
  return Object.prototype.hasOwnProperty.call(ROW_SHAPES, value);
}

/** The widths a shape declares, or `null` when the key is not in the list. */
export function widthsOf(shape: string): readonly number[] | null {
  return isRowShape(shape) ? ROW_SHAPES[shape].widths : null;
}

/**
 * Why a row does not resolve on the grid, or `null` when it does.
 *
 * Returns a REASON rather than a boolean, because every caller has to say what
 * was wrong: refusing a row without naming which of its widths broke is a
 * message an editor cannot act on. The three failures are distinct on purpose —
 * an unknown shape, the wrong number of columns, and a column whose width
 * disagrees with the shape's are three different mistakes.
 *
 * Nothing here is ever repaired. A row declared `6-6` with three columns is a
 * write that meant something the caller can state correctly, and silently
 * turning it into a `4-4-4` would be this system inventing a page nobody asked
 * for.
 */
export type RowShapeViolation =
  | { kind: "unknown_shape"; shape: string }
  | { kind: "column_count"; shape: string; expected: number; actual: number }
  | { kind: "column_width"; shape: string; index: number; expected: number; actual: number };

export function rowShapeViolation(
  shape: string,
  widths: readonly number[],
): RowShapeViolation | null {
  const expected = widthsOf(shape);
  if (!expected) return { kind: "unknown_shape", shape };
  if (expected.length !== widths.length) {
    return { kind: "column_count", shape, expected: expected.length, actual: widths.length };
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (expected[i] !== widths[i]) {
      return {
        kind: "column_width",
        shape,
        index: i,
        expected: expected[i]!,
        actual: widths[i]!,
      };
    }
  }
  return null;
}
