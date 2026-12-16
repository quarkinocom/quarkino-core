import { describe, expect, it } from "vitest";
import {
  GRID_COLUMNS,
  ROW_SHAPES,
  ROW_SHAPE_KEYS,
  isRowShape,
  rowShapeViolation,
  widthsOf,
} from "../../src/services/content/layout/row-shapes.js";

/**
 * The grid's allow-list (M46 T46.1a AC4, AC7, AC8; D46.1).
 *
 * The interesting assertions here are the NEGATIVE ones. That `6-6` resolves is
 * nearly tautological; what the milestone rests on is that `5-7` cannot be
 * composed, that a shape declared with the wrong number of columns is named
 * rather than repaired, and that every entry in the list is dated so a future
 * session can tell an original shape from one somebody added.
 */
describe("layout row shapes", () => {
  it("declares exactly the eight shapes D46.1 settled on", () => {
    expect([...ROW_SHAPE_KEYS].sort()).toEqual(
      ["12", "3-3-3-3", "3-9", "4-4-4", "4-8", "6-6", "8-4", "9-3"].sort(),
    );
  });

  it("every shape fills the grid exactly, and carries the milestone that added it", () => {
    for (const [key, definition] of Object.entries(ROW_SHAPES)) {
      const sum = definition.widths.reduce((total, width) => total + width, 0);
      expect(sum, `shape "${key}" must fill all ${GRID_COLUMNS} columns`).toBe(GRID_COLUMNS);
      expect(definition.since, `shape "${key}" must record the milestone that added it`).toMatch(
        /^M\d+$/,
      );
      expect(definition.widths.join("-"), `shape "${key}" must be named by its widths`).toBe(key);
    }
  });

  it("refuses a width combination that is not on the list, rather than accepting a valid sum", () => {
    // 5+7 sums to twelve and is still not a shape. That is the point of a
    // closed list: the grid does not accept everything that adds up.
    expect(isRowShape("5-7")).toBe(false);
    expect(widthsOf("5-7")).toBeNull();
    expect(rowShapeViolation("5-7", [5, 7])).toEqual({ kind: "unknown_shape", shape: "5-7" });
  });

  it("names the column count when a row has the wrong number of columns", () => {
    expect(rowShapeViolation("6-6", [4, 4, 4])).toEqual({
      kind: "column_count",
      shape: "6-6",
      expected: 2,
      actual: 3,
    });
  });

  it("names the position when one column's width disagrees with the shape", () => {
    expect(rowShapeViolation("8-4", [4, 8])).toEqual({
      kind: "column_width",
      shape: "8-4",
      index: 0,
      expected: 8,
      actual: 4,
    });
  });

  it("resolves the awkward combinations, not only the clean split", () => {
    for (const key of ROW_SHAPE_KEYS) {
      expect(rowShapeViolation(key, ROW_SHAPES[key].widths), `shape "${key}"`).toBeNull();
    }
  });
});
