import { describe, expect, it } from "vitest";
import { isSafeRegexSource } from "./safe-regex.js";

describe("isSafeRegexSource (#146)", () => {
  it("🔴 refuses the catastrophic shapes", () => {
    for (const bad of [
      "^(a+)+$",
      "(a*)*",
      "(a|a)*",
      "(a|ab)+",
      "(x+x+)+y",
      "(\\d+)*",
      "(a)\\1",
      "((a+))+",
    ]) {
      expect(isSafeRegexSource(bad), bad).toBe(false);
    }
  });
  it("🔴 refuses a run of more than three repeats, whose cost grows as a power of the input", () => {
    // Four adjacent `\d*` take about a second on 400 digits; a `?` chain is 2^n.
    for (const bad of [
      "^\\d*\\d*\\d*\\d*x$",
      "a?a?a?a?aaaa",
      "\\d+\\w+\\d+\\w+$",
      "x{1,9}y{2,}z*w+",
    ]) {
      expect(isSafeRegexSource(bad), bad).toBe(false);
    }
  });
  it("accepts ordinary formats", () => {
    for (const ok of [
      "^[0-9]{5}$",
      "^\\d{3}-\\d{4}$",
      "^[A-Z]{2}\\d+$",
      "^(?:\\+98|0)9\\d{9}$",
      "^(ab)?c+$",
      "[(+]+",
      "^(a|b)$",
      "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$",
      "^[A-Z]{2}[0-9]{2}[A-Z0-9]{4}[0-9]{7}[A-Z0-9]{0,16}$",
    ]) {
      expect(isSafeRegexSource(ok), ok).toBe(true);
    }
  });
});
