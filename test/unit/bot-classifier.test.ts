import { describe, expect, it } from "vitest";
import { isbot } from "isbot";
import { classifyVisitor, looksLikeBrowser } from "../../src/services/content/bot-classifier.js";

/**
 * Who read this - a person or a program? (M55 T55.2a, #434)
 *
 * The classifier is pure and synchronous over a string (AC10), so it is tested
 * exhaustively here and nowhere else has to guess. The table is real agents,
 * copied as they are actually sent, because a made-up user-agent tests the
 * regex against itself.
 */

const BROWSERS: Record<string, string> = {
  "Chrome, Windows desktop":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  "Chrome, Android":
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36",
  "Chrome on iOS (CriOS, no Chrome/ token)":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/128.0.6613.75 Mobile/15E148 Safari/604.1",
  "Safari, iOS":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  "Safari, macOS":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  "Firefox, Linux": "Mozilla/5.0 (X11; Linux x86_64; rv:129.0) Gecko/20100101 Firefox/129.0",
  "Firefox on iOS (FxiOS)":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/128.0 Mobile/15E148 Safari/605.1.15",
  Edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0",
  Opera:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 OPR/113.0.0.0",
  "Samsung Internet":
    "Mozilla/5.0 (Linux; Android 13; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36",
  "Internet Explorer 11": "Mozilla/5.0 (Windows NT 10.0; Trident/7.0; rv:11.0) like Gecko",
};

const CRAWLERS: Record<string, string> = {
  Googlebot: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  bingbot: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
  GPTBot:
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.0; +https://openai.com/gptbot",
  ClaudeBot: "Mozilla/5.0 (compatible; ClaudeBot/1.0; +https://crawler.example.test/info)",
  AhrefsBot: "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
};

/** The evergreen Googlebot: a real crawler carrying a real browser's tokens. */
const GOOGLEBOT_EVERGREEN =
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/128.0.6613.84 Safari/537.36";

describe("M55 T55.2a - a browser is a browser (AC1)", () => {
  for (const [name, agent] of Object.entries(BROWSERS)) {
    it(`records ${name} as a human read`, () => {
      expect(classifyVisitor(agent), `${name} was classified a bot`).toBe(false);
    });
  }
});

describe("M55 T55.2a - a named crawler is a bot (AC2)", () => {
  // One case per agent, named, so a shrinking pattern set fails saying WHICH
  // crawler stopped being recognised rather than "1 of 5 failed".
  for (const [name, agent] of Object.entries(CRAWLERS)) {
    it(`records ${name} as a bot`, () => {
      expect(classifyVisitor(agent), `${name} was classified a human reader`).toBe(true);
    });
  }
});

describe("M55 T55.2a - the dual pass, and why the order matters", () => {
  it("classifies a string NO list has ever seen as a bot (AC3)", () => {
    // The assertion that separates this design from a deny-list. A deny-list's
    // answer here is "human", and it is that answer for every scraper written
    // after the list was last updated.
    //
    // The FIRST assertion is what keeps the other two honest. This case only
    // discriminates while the deny-list genuinely misses the string, and the
    // sabotage for this task found that out the hard way: the agent this test
    // used at first ended `+https://example.invalid/…`, isbot matched it on
    // `http`, and the case passed against a deny-list — proving nothing while
    // reading exactly like proof. If a future isbot learns this string, this
    // line fails and says to pick another one, rather than quietly leaving the
    // design's one discriminating assertion a tautology.
    const novel = "Quarkino-Probe/1.0 (a string no list has ever seen)";
    expect(isbot(novel), "the deny-list now knows this agent — choose a novel one").toBe(false);
    expect(looksLikeBrowser(novel), "the allow-list admitted an unknown agent").toBe(false);
    expect(classifyVisitor(novel)).toBe(true);
  });

  it("catches a crawler wearing a browser's tokens, on the SECOND pass", () => {
    // This is why the deny-list runs at all: the evergreen Googlebot carries
    // `Chrome/128` and `Safari/537.36` and passes the allow-list outright.
    expect(
      looksLikeBrowser(GOOGLEBOT_EVERGREEN),
      "the allow-list was expected to admit this - the second pass is what catches it",
    ).toBe(true);
    expect(classifyVisitor(GOOGLEBOT_EVERGREEN)).toBe(true);
  });

  it("classifies a missing user-agent as a bot (AC4)", () => {
    // A browser always sends one. Its absence is a program that did not bother.
    expect(classifyVisitor(null)).toBe(true);
    expect(classifyVisitor(undefined)).toBe(true);
    expect(classifyVisitor("")).toBe(true);
  });

  it("classifies a tool that never claimed to be a browser as a bot", () => {
    const tools = ["curl/8.5.0", "python-requests/2.32.3", "Wget/1.21.4", "PostmanRuntime/7.41.0"];
    for (const agent of tools) {
      expect(classifyVisitor(agent), `${agent} was classified a human reader`).toBe(true);
    }
  });

  it("does not admit a bare `Mozilla/5.0` with no family token", () => {
    // The prefix alone is trivially copied and says nothing. Both halves of the
    // first pass have to hold.
    expect(classifyVisitor("Mozilla/5.0")).toBe(true);
    expect(classifyVisitor("Mozilla/5.0 (compatible)")).toBe(true);
  });

  it("does not admit a family token without the Mozilla lineage", () => {
    expect(classifyVisitor("Chrome/128.0.0.0")).toBe(true);
  });
});

describe("M55 T55.2a - the classifier cannot fail a visit (AC10)", () => {
  it("is synchronous and returns a boolean for any string at all", () => {
    for (const agent of ["", " ", "\t\n", "a".repeat(20_000)]) {
      expect(typeof classifyVisitor(agent)).toBe("boolean");
    }
  });
});
