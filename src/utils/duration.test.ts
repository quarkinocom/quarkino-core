import { describe, expect, it } from "vitest";
import { parseDurationToMs } from "./duration.js";

describe("parseDurationToMs", () => {
  it("parses each unit to milliseconds", () => {
    expect(parseDurationToMs("45s")).toBe(45_000);
    expect(parseDurationToMs("15m")).toBe(900_000);
    expect(parseDurationToMs("1h")).toBe(3_600_000);
    expect(parseDurationToMs("30d")).toBe(30 * 24 * 60 * 60 * 1000);
    expect(parseDurationToMs("2w")).toBe(2 * 7 * 24 * 60 * 60 * 1000);
  });

  it("trims surrounding whitespace", () => {
    expect(parseDurationToMs("  15m  ")).toBe(900_000);
  });

  it("accepts zero", () => {
    expect(parseDurationToMs("0m")).toBe(0);
  });

  it.each(["15", "m", "", "1x", "1.5m", "-5m", "1 5m", "15M"])(
    "throws on the invalid input %j",
    (input) => {
      expect(() => parseDurationToMs(input)).toThrow(/invalid duration/i);
    },
  );
});
