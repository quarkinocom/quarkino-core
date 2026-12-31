import { describe, expect, it } from "vitest";
import { bestMatches, foldWords, matchRank } from "./words.js";

const thing = (names: string[], words: string[] = []) => ({ names, words });

describe("finding a thing by its words", () => {
  it("🔴 reads the ways one Persian word is typed as one", () => {
    // An Arabic keyboard's letters, a joiner typed or left out, vowel marks, both scripts' digits.
    expect(foldWords("كيف‌پول")).toBe(foldWords("کیفپول"));
    expect(foldWords("سفارشِ ۱۲")).toBe("سفارش 12");
    expect(foldWords("آدرس")).toBe(foldWords("ادرس"));
    expect(foldWords("Logo (dark)")).toBe("logo dark");
  });

  it("asks for every word, at the start of a word or inside a longer one", () => {
    const hours = thing(["ساعت کاری", "Opening hours"], ["پابرگ"]);
    expect(matchRank("ساعت کاری", hours)).toBe(0);
    expect(matchRank("ساعت", hours)).toBe(1);
    expect(matchRank("کاری", hours)).toBe(2);
    expect(matchRank("کاری پابرگ", hours)).toBe(3);
    expect(matchRank("ening", hours)).toBe(2);
    // Two letters inside a word are not a find: "ho" begins one, "ur" only stands in it.
    expect(matchRank("ho", hours)).toBe(2);
    expect(matchRank("ur", hours)).toBeNull();
    expect(matchRank("ساعت لوگو", hours)).toBeNull();
    expect(matchRank("  ", hours)).toBeNull();
    expect(matchRank("()", hours)).toBeNull();
  });

  it("puts the exact name first, and what is only called so last", () => {
    const list = [thing(["Favicon"], ["logo"]), thing(["Logo colour"]), thing(["Logo"])];
    expect(bestMatches("logo", list, (each) => each, 2).map((each) => each.names[0])).toEqual([
      "Logo",
      "Logo colour",
    ]);
  });
});
