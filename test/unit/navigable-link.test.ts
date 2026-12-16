import { describe, expect, it } from "vitest";
import {
  EVIL_HOST,
  OPEN_REDIRECT_EVASIONS,
  OUR_HOST,
  VALID_INTERNAL_TARGETS,
} from "../fixtures/open-redirect-corpus.js";
import {
  LinkRefusedError,
  MAX_LINK_LENGTH,
  navigableLink,
  type LinkRefusal,
} from "../../src/lib/navigable-link.js";
import { RedirectTargetError, navigableTarget } from "../../src/services/seo/redirect-target.js";

/**
 * The kernel's link rule (M76 T76.2), which content's redirects, short links
 * and menu items and the kernel's `url` field type all ask.
 *
 * Driven by the same corpus as `redirect-target.test.ts`: one rule, one corpus.
 * A second corpus here would be the sign of a second rule.
 */

const ALLOWED = [OUR_HOST];

const refusalOf = (raw: string, allowed: readonly string[] | null = ALLOWED): string => {
  try {
    navigableLink(raw, allowed);
    return "accepted";
  } catch (error) {
    return (error as LinkRefusedError).refusal;
  }
};

describe("navigableLink (M76 T76.2)", () => {
  it("refuses every entry in the evasion corpus, and the corpus is not empty", () => {
    expect(OPEN_REDIRECT_EVASIONS.length).toBeGreaterThan(30);
    const accepted = OPEN_REDIRECT_EVASIONS.filter((c) => refusalOf(c.target) === "accepted");
    expect(accepted.map((c) => c.target)).toEqual([]);
  });

  it("accepts the ordinary internal paths", () => {
    expect(VALID_INTERNAL_TARGETS.length).toBeGreaterThan(0);
    for (const target of VALID_INTERNAL_TARGETS) {
      expect(navigableLink(target, ALLOWED).kind, target).toBe("internal");
    }
  });

  it("names which rule was broken, as a reason and not as any surface's message key", () => {
    const expected: Record<LinkRefusal, string> = {
      empty: "   ",
      too_long: `/${"a".repeat(MAX_LINK_LENGTH + 1)}`,
      malformed: "not a url at all",
      not_a_path: `//${EVIL_HOST}`,
      scheme_not_allowed: "javascript:alert(1)",
      has_userinfo: `https://${OUR_HOST}@${EVIL_HOST}`,
      host_not_allowed: `https://${EVIL_HOST}`,
    };
    for (const [refusal, raw] of Object.entries(expected)) {
      expect(refusalOf(raw), raw.slice(0, 40)).toBe(refusal);
    }
  });

  it("with no allow-list, any host is allowed and every other rule still applies", () => {
    expect(navigableLink(`https://${EVIL_HOST}/a`, null)).toEqual({
      target: `https://${EVIL_HOST}/a`,
      kind: "external",
      host: EVIL_HOST,
    });
    expect(refusalOf(`https://${OUR_HOST}@${EVIL_HOST}`, null)).toBe("has_userinfo");
    expect(refusalOf("javascript:alert(1)", null)).toBe("scheme_not_allowed");
    expect(refusalOf(`//${EVIL_HOST}`, null)).toBe("not_a_path");
  });

  it("stores the string a browser will follow", () => {
    expect(navigableLink("ht\ttps://example.test/a", null).target).toBe("https://example.test/a");
    expect(refusalOf("\t\n\r")).toBe("empty");
  });
});

describe("content's surfaces translate the reason, never pass it through", () => {
  it("each kernel reason reaches a redirect surface as its own `redirect.*` key", () => {
    const raws = [
      "   ",
      `/${"a".repeat(MAX_LINK_LENGTH + 1)}`,
      "not a url at all",
      `//${EVIL_HOST}`,
      "javascript:alert(1)",
      `https://${OUR_HOST}@${EVIL_HOST}`,
      `https://${EVIL_HOST}`,
    ];
    const pairs = raws.map((raw) => {
      try {
        navigableTarget(raw, ALLOWED);
        return "accepted";
      } catch (error) {
        expect(error).toBeInstanceOf(RedirectTargetError);
        return `${refusalOf(raw)} → ${(error as RedirectTargetError).reason}`;
      }
    });
    expect(pairs).toEqual([
      "empty → redirect.target_empty",
      "too_long → redirect.target_too_long",
      "malformed → redirect.target_malformed",
      "not_a_path → redirect.target_not_a_path",
      "scheme_not_allowed → redirect.target_scheme_not_allowed",
      "has_userinfo → redirect.target_has_userinfo",
      "host_not_allowed → redirect.target_host_not_allowed",
    ]);
  });
});
