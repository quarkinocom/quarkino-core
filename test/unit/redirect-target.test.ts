import { describe, expect, it } from "vitest";
import {
  EVIL_HOST,
  OPEN_REDIRECT_EVASIONS,
  OUR_HOST,
  VALID_INTERNAL_TARGETS,
} from "../fixtures/open-redirect-corpus.js";
import {
  hostAllowed,
  hostOf,
  MAX_TARGET_LENGTH,
  parseAllowedHosts,
  RedirectTargetError,
  validateRedirectTarget,
} from "../../src/services/seo/redirect-target.js";

/**
 * The open-redirect constraint (M47 T47.1b).
 *
 * The corpus is a fixture and is driven from here AND from the short-link
 * tests (T47.2a AC2). If a short link ever needs a different corpus, the
 * constraint has been implemented twice — which is the failure this shape
 * exists to make visible.
 */

/** The instance's own host is always allowed; `evil.example` never is. */
const ALLOWED = [OUR_HOST];

describe("validateRedirectTarget (M47 T47.1b)", () => {
  // ---------------------------------------------------------------------------
  // AC1 — the evasion corpus. Every entry must be refused, and none of them is
  // refused by a naive same-origin check.
  // ---------------------------------------------------------------------------

  it.each(OPEN_REDIRECT_EVASIONS.map((c) => [c.why, c.target] as const))(
    "refuses %s (AC1)",
    (why, target) => {
      expect(() => validateRedirectTarget(target, ALLOWED), `${why}: ${target}`).toThrow(
        RedirectTargetError,
      );
    },
  );

  it("refuses every entry in the corpus, and the corpus is not empty", () => {
    // A guard on the guard: an `it.each` over an accidentally-empty array is a
    // green test that asserts nothing.
    expect(OPEN_REDIRECT_EVASIONS.length).toBeGreaterThan(30);
    const accepted = OPEN_REDIRECT_EVASIONS.filter((c) => {
      try {
        validateRedirectTarget(c.target, ALLOWED);
        return true;
      } catch {
        return false;
      }
    });
    expect(accepted.map((c) => c.target)).toEqual([]);
  });

  it("never lets a corpus entry through even when its host looks familiar", () => {
    // The same corpus, with the site's own host on the allow-list AND a
    // permissive wildcard-shaped entry. Nothing here should change.
    for (const { target, why } of OPEN_REDIRECT_EVASIONS) {
      expect(() => validateRedirectTarget(target, [OUR_HOST, `.${OUR_HOST}`]), why).toThrow();
    }
  });

  // ---------------------------------------------------------------------------
  // AC2 — a same-origin target is accepted, or the feature is unusable.
  // ---------------------------------------------------------------------------

  it.each(VALID_INTERNAL_TARGETS)("accepts the internal path %s (AC2)", (target) => {
    const verdict = validateRedirectTarget(target, ALLOWED);
    expect(verdict.kind).toBe("internal");
    expect(verdict.host).toBeNull();
    expect(verdict.target).toBe(target);
  });

  it("accepts an absolute URL to our OWN host as an ordinary target (AC2)", () => {
    const verdict = validateRedirectTarget(`https://${OUR_HOST}/products`, ALLOWED);
    expect(verdict.kind).toBe("external");
    expect(verdict.host).toBe(OUR_HOST);
  });

  // ---------------------------------------------------------------------------
  // AC3 — an allow-listed external host is accepted.
  // ---------------------------------------------------------------------------

  it("accepts an allow-listed external host (AC3)", () => {
    const verdict = validateRedirectTarget("https://partner.example/offer", [
      OUR_HOST,
      "partner.example",
    ]);
    expect(verdict.kind).toBe("external");
    expect(verdict.host).toBe("partner.example");
  });

  it("accepts a subdomain only when the entry opts into one with a leading dot", () => {
    expect(() =>
      validateRedirectTarget("https://shop.partner.example/x", ["partner.example"]),
    ).toThrow();
    const verdict = validateRedirectTarget("https://shop.partner.example/x", [".partner.example"]);
    expect(verdict.host).toBe("shop.partner.example");
  });

  it("matches the allow-list by host, never by substring", () => {
    // `not-ourdomain.example` CONTAINS the allow-listed host and is not it.
    expect(hostAllowed(`not-${OUR_HOST}`, [OUR_HOST])).toBe(false);
    expect(hostAllowed(`${OUR_HOST}.${EVIL_HOST}`, [OUR_HOST])).toBe(false);
    expect(hostAllowed(OUR_HOST, [OUR_HOST])).toBe(true);
    // A dotted entry allows the bare host too — `.example.com` means "this and
    // anything under it", which is what an operator writing it means.
    expect(hostAllowed("partner.example", [".partner.example"])).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // The refusal reasons, because an operator has to be able to fix the input.
  // ---------------------------------------------------------------------------

  it("names which rule was broken", () => {
    const reasonOf = (target: string, allowed = ALLOWED) => {
      try {
        validateRedirectTarget(target, allowed);
        return "accepted";
      } catch (error) {
        return (error as RedirectTargetError).reason;
      }
    };
    expect(reasonOf("")).toBe("redirect.target_empty");
    expect(reasonOf("   ")).toBe("redirect.target_empty");
    expect(reasonOf(`/${"a".repeat(MAX_TARGET_LENGTH + 1)}`)).toBe("redirect.target_too_long");
    expect(reasonOf(`//${EVIL_HOST}`)).toBe("redirect.target_not_a_path");
    expect(reasonOf("javascript:alert(1)")).toBe("redirect.target_scheme_not_allowed");
    expect(reasonOf(`https://${OUR_HOST}@${EVIL_HOST}`)).toBe("redirect.target_has_userinfo");
    expect(reasonOf(`https://${EVIL_HOST}`)).toBe("redirect.target_host_not_allowed");
    expect(reasonOf("not a url at all")).toBe("redirect.target_malformed");
  });

  it("strips what a browser strips, and stores the string the browser will follow", () => {
    // A tab inside an otherwise ordinary path is removed rather than stored,
    // so what we hold and what the browser resolves are the same string.
    expect(validateRedirectTarget("/pro\tducts", ALLOWED).target).toBe("/products");
  });

  it("treats a target made only of stripped characters as empty, not as a path", () => {
    expect(() => validateRedirectTarget("\t\n\r", ALLOWED)).toThrow(RedirectTargetError);
  });
});

describe("the allow-list setting", () => {
  it("splits on newlines and commas, lower-cases and de-duplicates", () => {
    expect(parseAllowedHosts("Partner.Example\n other.example, partner.example")).toEqual([
      "partner.example",
      "other.example",
    ]);
  });

  it("treats a non-string setting as no allow-list at all", () => {
    // Fail closed: an allow-list that failed to load must not read as "any
    // host", which is the direction that turns a config error into an open
    // redirector.
    expect(parseAllowedHosts(undefined)).toEqual([]);
    expect(parseAllowedHosts(42)).toEqual([]);
    expect(parseAllowedHosts(null)).toEqual([]);
  });

  it("reads the instance's own host out of its configured URL", () => {
    expect(hostOf("https://Shop.Example:3000")).toBe("shop.example");
    expect(hostOf("not a url")).toBeNull();
  });
});
