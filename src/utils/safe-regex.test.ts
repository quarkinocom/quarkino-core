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
  it("accepts ordinary formats", () => {
    for (const ok of [
      "^[0-9]{5}$",
      "^\\d{3}-\\d{4}$",
      "^[A-Z]{2}\\d+$",
      "^(?:\\+98|0)9\\d{9}$",
      "^(ab)?c+$",
      "[(+]+",
      "^(a|b)$",
    ]) {
      expect(isSafeRegexSource(ok), ok).toBe(true);
    }
  });
});
