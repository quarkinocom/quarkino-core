import { describe, expect, it } from "vitest";

import {
  assertExactRedirectSource,
  assertRedirectPatternRule,
  expandRedirectTarget,
  expandedTargetIsSafe,
  matchRedirectPattern,
  parseRedirectPattern,
  RedirectPatternError,
  type RedirectPatternRefusal,
} from "../../src/services/seo/redirect-pattern.js";

/**
 * The restricted redirect pattern (M65 T65.1, #497).
 *
 * The pure half, tested here so the resolution tests can be about resolution.
 * Three claims carry the task and each one has its own section below:
 *
 *   - the syntax is restricted, so no operator can put a slow pattern on the
 *     404 path (AC 7);
 *   - a rule that maps its own output back onto its own input is refused at
 *     save, which write-time ring detection between ROWS cannot do (AC 5);
 *   - the capture is attacker-controlled, and splicing it into a URL is
 *     re-validated rather than trusted.
 */

/** The reason a refusal carried, or the string `"accepted"` if there was none. */
function refusalOf(source: string, target: string, kind: "internal" | "external" = "internal") {
  try {
    assertRedirectPatternRule(source, target, kind);
    return "accepted";
  } catch (error) {
    if (error instanceof RedirectPatternError) return error.reason satisfies RedirectPatternRefusal;
    throw error;
  }
}

describe("redirect patterns — the syntax", () => {
  it("parses a prefix rule into the two literal halves", () => {
    expect(parseRedirectPattern("/old/*")).toEqual({ prefix: "/old/", suffix: "" });
  });

  it("parses a suffix rule", () => {
    expect(parseRedirectPattern("/*.html")).toEqual({ prefix: "/", suffix: ".html" });
  });

  it("refuses a source with no wildcard — that is an exact redirect", () => {
    expect(refusalOf("/old/thing", "/new")).toBe("redirect.pattern_no_wildcard");
  });

  it("refuses a second wildcard", () => {
    expect(refusalOf("/old/*/*", "/new")).toBe("redirect.pattern_many_wildcards");
  });

  // ---------------------------------------------------------------------------
  // AC 7 — the restricted syntax, and the reason it exists. Patterns run on the
  // 404 path, so an operator-authored regex there is a denial of service one
  // save away.
  // ---------------------------------------------------------------------------

  it.each([
    ["/old/(.*)", "a capture group"],
    ["/old/.+*", "a quantifier"],
    ["/old/[a-z]*", "a character class"],
    ["/old/a{2,}*", "a repetition"],
    ["/old/a|b*", "an alternation"],
    ["/old/^*", "an anchor"],
    ["/old/*$", "an end anchor"],
    ["/old/\\d*", "an escape"],
  ])("refuses %s — %s is not part of this syntax (AC 7)", (source) => {
    expect(refusalOf(source, "/new/*")).toBe("redirect.pattern_metacharacter");
  });

  it("refuses the classic catastrophic-backtracking pattern rather than compiling it (AC 7)", () => {
    // `(a+)+$` against a long run of `a` is the textbook exponential blow-up.
    // The point is not that it is refused as slow — nothing here compiles a
    // regular expression at all, so it is refused as a metacharacter, and the
    // 404 path has no evaluation cost to bound.
    expect(refusalOf("/(a+)+$*", "/new/*")).toBe("redirect.pattern_metacharacter");
  });

  it("accepts the ordinary path characters a regex would have claimed", () => {
    // A dot and a hyphen are ordinary in real URLs. Refusing them would refuse
    // exactly the paths this feature exists to move.
    expect(refusalOf("/spring-sale/*", "/sale/*")).toBe("accepted");
    expect(refusalOf("/*.html", "/*")).toBe("accepted");
  });

  it("accepts a non-ASCII pattern — a Persian slug is a path, not a character class", () => {
    expect(refusalOf("/کیف-چرم/*", "/bags/*")).toBe("accepted");
  });

  // ---------------------------------------------------------------------------
  // AC 8 — the replacement's use of the capture, validated at save.
  // ---------------------------------------------------------------------------

  it("refuses a $1-style capture reference and names the form that works (AC 8)", () => {
    expect(refusalOf("/old/*", "/new/$1")).toBe("redirect.pattern_capture_reference");
  });

  it("refuses $3, which under this syntax can never refer to anything (AC 8)", () => {
    expect(refusalOf("/old/*", "/new/$3")).toBe("redirect.pattern_capture_reference");
  });

  it("refuses two wildcards in the replacement — there is one capture to place (AC 8)", () => {
    expect(refusalOf("/old/*", "/new/*/*")).toBe("redirect.pattern_target_wildcard_unmatched");
  });

  it("accepts a constant replacement — discarding the capture is a choice", () => {
    expect(refusalOf("/old/*", "/somewhere-else")).toBe("accepted");
  });
});

describe("redirect patterns — matching", () => {
  const prefix = parseRedirectPattern("/old/*");
  const suffix = parseRedirectPattern("/*.html");

  it("captures the tail of a prefix match", () => {
    expect(matchRedirectPattern(prefix, "/old/thing")).toBe("thing");
    expect(matchRedirectPattern(prefix, "/old/a/b/c")).toBe("a/b/c");
  });

  it("captures the head of a suffix match", () => {
    expect(matchRedirectPattern(suffix, "/about.html")).toBe("about");
  });

  it("does not match a path the rule does not cover", () => {
    expect(matchRedirectPattern(prefix, "/new/thing")).toBeNull();
    expect(matchRedirectPattern(suffix, "/about.php")).toBeNull();
  });

  it("returns an EMPTY capture rather than null when the wildcard covered nothing", () => {
    // The two are different answers and collapsing them into one falsy value
    // would turn "matched, with nothing in the wildcard" into "did not match".
    expect(matchRedirectPattern(prefix, "/old/")).toBe("");
  });

  it("does not let an overlapping prefix and suffix match the same characters", () => {
    // `/ab` + `bc` needs at least five characters. Without the length test the
    // capture would be computed from a negative length and `/abc` would match.
    const overlapping = parseRedirectPattern("/ab*bc");
    expect(matchRedirectPattern(overlapping, "/abc")).toBeNull();
    expect(matchRedirectPattern(overlapping, "/abXbc")).toBe("X");
  });

  it("puts the capture where the replacement's wildcard is", () => {
    expect(expandRedirectTarget("/new/*", "thing")).toBe("/new/thing");
    expect(expandRedirectTarget("/new/*-archived", "thing")).toBe("/new/thing-archived");
    expect(expandRedirectTarget("/constant", "thing")).toBe("/constant");
  });
});

// -----------------------------------------------------------------------------
// AC 5 — the discriminator. A rule whose output its own pattern matches is a
// fixed point INSIDE one rule; no walk between rows can see it.
// -----------------------------------------------------------------------------

describe("redirect patterns — a rule that matches its own output (AC 5)", () => {
  it("refuses the textbook case: /old/* → /old/*-new", () => {
    expect(refusalOf("/old/*", "/old/*-new")).toBe("redirect.pattern_self_match");
  });

  it("refuses a constant replacement the pattern itself matches", () => {
    // `/old/anything` → `/old/moved`, which `/old/*` matches, which maps to
    // `/old/moved`: a loop of length one built out of a pattern.
    expect(refusalOf("/old/*", "/old/moved")).toBe("redirect.pattern_self_match");
  });

  it("refuses a rule a PROBE capture would have passed", () => {
    // 🔴 The reason this is decided algebraically rather than by substituting a
    // value. `/a/*` → `/<capture>/b` does not loop for a capture of `PROBE`
    // (`/PROBE/b` is not under `/a/`) and does for a capture of `a/z`
    // (`/a/z/b` is). A probe answers "does THIS value loop"; the question is
    // "does ANY value loop".
    expect(refusalOf("/a/*", "/*/b")).toBe("redirect.pattern_self_match");
  });

  it("accepts the ordinary moved-section rule", () => {
    expect(refusalOf("/old/*", "/new/*")).toBe("accepted");
  });

  it("accepts a rule whose output re-enters but always SHRINKS", () => {
    // `/*.html` → `/*` strips an extension. Its output can come back —
    // `/a.html.html` → `/a.html` → `/a` — and it stops every time, because each
    // pass is strictly shorter. Refusing it would refuse a rule people
    // legitimately write, so "comes back" is not the test; "comes back without
    // getting shorter" is.
    expect(refusalOf("/*.html", "/*")).toBe("accepted");
  });

  it("does not ask the question of an external target — it cannot come back", () => {
    expect(refusalOf("/old/*", "https://ok.example/old/*-new", "external")).toBe("accepted");
  });
});

// -----------------------------------------------------------------------------
// 🔒 The capture is a substring of a request path a stranger chose.
// -----------------------------------------------------------------------------

describe("redirect patterns — the capture is attacker-controlled", () => {
  it("refuses a wildcard inside an external target's host", () => {
    // `https://ok.example*` with a capture of `.evil.example/x` resolves to a
    // different site entirely: the capture would be writing the host.
    expect(refusalOf("/old/*", "https://ok.example*", "external")).toBe(
      "redirect.pattern_wildcard_in_host",
    );
  });

  it("accepts a wildcard in an external target's PATH", () => {
    expect(refusalOf("/old/*", "https://ok.example/new/*", "external")).toBe("accepted");
  });

  it("refuses an expansion that became protocol-relative", () => {
    // A capture that turned `/x*` into `//evil.example` is an open redirect,
    // and the validator every stored target passes is what says so.
    expect(expandedTargetIsSafe("/x*", "//evil.example", "internal")).toBe(false);
    expect(expandedTargetIsSafe("/x*", "/\\evil.example", "internal")).toBe(false);
  });

  it("refuses an expansion that moved an external target to another host", () => {
    expect(expandedTargetIsSafe("https://ok.example/*", "https://evil.example/x", "external")).toBe(
      false,
    );
  });

  it("accepts an expansion that stayed where it was", () => {
    expect(expandedTargetIsSafe("/new/*", "/new/thing", "internal")).toBe(true);
    expect(
      expandedTargetIsSafe("https://ok.example/*", "https://ok.example/thing", "external"),
    ).toBe(true);
  });

  it("refuses an internal target that expanded into an absolute URL", () => {
    // The KIND must not change either: an operator who wrote a path did not
    // write a link to another site, however allow-listed it is.
    expect(expandedTargetIsSafe("/new/*", "https://ok.example/x", "internal")).toBe(false);
  });
});

describe("exact redirects", () => {
  it("refuses a wildcard in an exact source — that is a pattern nobody declared", () => {
    // Stored, it would be a redirect from the literal path `/old/*`, which
    // nothing will ever request. It would sit in the list looking like a rule.
    expect(() => assertExactRedirectSource("/old/*")).toThrow(RedirectPatternError);
  });

  it("accepts an ordinary path", () => {
    expect(() => assertExactRedirectSource("/old/thing")).not.toThrow();
  });
});
