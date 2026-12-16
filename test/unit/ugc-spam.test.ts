import { describe, expect, it } from "vitest";
import { countLinks, screenBody } from "../../src/services/ugc/ugc-spam.js";

// T24.4 — the pure spam heuristics.

const base = { bannedWords: [] as string[], maxLinks: 3, reportThreshold: 3 };

describe("screenBody (T24.4)", () => {
  it("flags a banned word (case-insensitive, word-boundary)", () => {
    const cfg = { ...base, bannedWords: ["viagra", "casino"] };
    expect(screenBody("Buy VIAGRA now!", cfg)).toEqual({ spam: true, reason: "banned_word" });
    expect(screenBody("online casino", cfg).spam).toBe(true);
    // a substring inside a longer word is NOT a hit
    expect(screenBody("this is advantageous", { ...base, bannedWords: ["tag"] }).spam).toBe(false);
  });

  it("flags more links than the cap, allows up to it", () => {
    const text = "see https://a.com https://b.com https://c.com https://d.com";
    expect(countLinks(text)).toBe(4);
    expect(screenBody(text, { ...base, maxLinks: 3 })).toEqual({
      spam: true,
      reason: "too_many_links",
    });
    expect(screenBody("one https://a.com link", { ...base, maxLinks: 3 }).spam).toBe(false);
  });

  it("passes clean text", () => {
    expect(screenBody("A genuinely lovely bag, great quality.", base)).toEqual({ spam: false });
  });
});
