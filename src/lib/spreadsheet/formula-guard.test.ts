import { describe, expect, it } from "vitest";
import { denutralise, neutralise } from "./formula-guard.js";

describe("formula neutralisation (T42.1b AC3)", () => {
  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r=1", "=cmd|'/c calc'!A0"])(
    "guards %j so a spreadsheet cannot execute it",
    (hostile) => {
      const guarded = neutralise(hostile);
      expect(guarded.startsWith("'")).toBe(true);
      // The apostrophe is what a spreadsheet reads as "this is text".
      expect(guarded.slice(1)).toBe(hostile);
    },
  );

  it.each(["Acme Ltd", "", "00123", "a-b", "1-2", "x=y"])(
    "leaves %j alone — a guard on an ordinary value is corruption",
    (ordinary) => {
      expect(neutralise(ordinary)).toBe(ordinary);
    },
  );

  it.each(["=1+1", "'=1+1", "'", "''", "Acme", "-5", "'-5", "", "x", "'x"])(
    "round-trips %j exactly, which is what T42.3d AC1 rests on",
    (value) => {
      expect(denutralise(neutralise(value))).toBe(value);
    },
  );

  it("does not strip an apostrophe the operator typed", () => {
    // `'x` is not a formula, so it was never guarded, so nothing is removed.
    expect(neutralise("'x")).toBe("''x");
    expect(denutralise("'x")).toBe("'x");
  });
});
