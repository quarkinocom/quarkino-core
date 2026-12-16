import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DENIED_ROUTES,
  READ_ONLY_EXEMPT,
  isDeniedForImpersonation,
  isDeniedForReadOnlyImpersonation,
} from "../../src/plugins/impersonation-denylist.js";

/**
 * A read-only visit cannot write, BY CONSTRUCTION (M64 T64.1, exit criterion 3).
 *
 * The denylist beside it is an enumeration, and its own meta-test proves no
 * route was forgotten by re-checking the whole inventory every run. This rule
 * needs no such proof and that is the entire point of it: the refusal is a
 * property of the METHOD, so there is no list, so there is no member to forget.
 *
 * What is worth asserting, then, is not that the current routes are covered —
 * it is that the rule has the shape that makes coverage automatic:
 *
 *  - the corpus is the generated inventory, so a route added next year is in it
 *    the moment it is served, and it is covered without this file changing;
 *  - the exemption set has exactly ONE member. The header says a second one
 *    would turn the rule back into an enumeration, and this is that sentence
 *    made executable rather than left as advice.
 */

const REPO_ROOT = join(import.meta.dirname, "../..");

interface Endpoint {
  method: string;
  path: string;
}

/** Every endpoint the app serves, from `npm run gen:inventory`'s artifact. */
function endpoints(): Endpoint[] {
  const yaml = readFileSync(join(REPO_ROOT, "docs/endpoints/endpoints.graph.yaml"), "utf8");
  const out: Endpoint[] = [];
  for (const m of yaml.matchAll(/^ {2}- id: (GET|POST|PATCH|PUT|DELETE) (\S+)$/gm)) {
    out.push({ method: m[1]!, path: m[2]! });
  }
  return out;
}

const toRoutePattern = (path: string) =>
  path.replace(/\{(\w+)\}/g, ":$1").replace(/\/$/, "") || "/";

const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

describe("the corpus is real, so the rule below is not vacuous", () => {
  it("reads a large inventory with mutating and reading routes in it", () => {
    const all = endpoints();
    expect(all.length).toBeGreaterThan(500);
    expect(all.filter((e) => MUTATING.has(e.method)).length).toBeGreaterThan(200);
    expect(all.filter((e) => e.method === "GET").length).toBeGreaterThan(200);
  });
});

describe("a read-only visit refuses every mutation (AC 1)", () => {
  it("refuses EVERY mutating endpoint the app serves, but one", () => {
    const survivors = endpoints()
      .filter((e) => MUTATING.has(e.method))
      .filter((e) => !isDeniedForReadOnlyImpersonation(e.method, toRoutePattern(e.path)))
      .map((e) => `${e.method} ${e.path}`);
    expect(
      survivors,
      "a read-only visit could still write through these. The rule is by METHOD, so a survivor " +
        "means the exemption set has grown — which is a design change, not a fix",
    ).toEqual([`${READ_ONLY_EXEMPT.method} ${READ_ONLY_EXEMPT.url}`]);
  });

  it("refuses a mutating route that does not exist at all", () => {
    // The case the enumeration approach cannot answer: a route nobody has
    // written. The refusal must not depend on the route being known, or a
    // handler added next year is unprotected until somebody remembers it.
    expect(isDeniedForReadOnlyImpersonation("POST", "/some/route/invented/today")).toBe(true);
    expect(isDeniedForReadOnlyImpersonation("DELETE", "/x")).toBe(true);
    expect(isDeniedForReadOnlyImpersonation("patch", "/y")).toBe(true); // and case-insensitively
  });

  it("refuses routes the ORDINARY denylist has never heard of", () => {
    // The claim that separates the two rules. Every one of these is allowed to
    // an ordinary visit and refused to a read-only one.
    const named = new Set(DENIED_ROUTES.map((r) => `${r.method} ${r.url}`));
    const ordinaryMayWrite = endpoints()
      .filter((e) => MUTATING.has(e.method))
      .map((e) => ({ method: e.method, url: toRoutePattern(e.path) }))
      .filter((e) => !named.has(`${e.method} ${e.url}`))
      .filter((e) => !isDeniedForImpersonation(e.method, e.url));
    expect(ordinaryMayWrite.length).toBeGreaterThan(100);
    expect(
      ordinaryMayWrite.filter((e) => !isDeniedForReadOnlyImpersonation(e.method, e.url)),
    ).toEqual([{ method: READ_ONLY_EXEMPT.method, url: READ_ONLY_EXEMPT.url }]);
  });
});

describe("reading is untouched (AC 2)", () => {
  it("allows every GET the app serves", () => {
    const refused = endpoints()
      .filter((e) => e.method === "GET")
      .filter((e) => isDeniedForReadOnlyImpersonation(e.method, toRoutePattern(e.path)))
      .map((e) => `${e.method} ${e.path}`);
    expect(
      refused,
      "a read-only visit exists to READ; refusing a GET would make it useless",
    ).toEqual([]);
  });
});

describe("the exemption is one, and it says why (AC 6)", () => {
  it("is exactly the exit, with a written reason", () => {
    // A second exemption is the moment the rule stops being a method rule. The
    // assertion is deliberately on the SHAPE — one entry — rather than on a
    // count that a future entry could quietly increment.
    expect(READ_ONLY_EXEMPT.method).toBe("POST");
    expect(READ_ONLY_EXEMPT.url).toBe("/auth/impersonate/stop");
    expect(READ_ONLY_EXEMPT.reason.length).toBeGreaterThan(60);
  });

  it("does not exempt the exit's neighbours", () => {
    // Prefix and method both matter: the exemption is one route, not a family.
    expect(isDeniedForReadOnlyImpersonation("POST", "/auth/impersonate/stop/x")).toBe(true);
    expect(isDeniedForReadOnlyImpersonation("DELETE", "/auth/impersonate/stop")).toBe(true);
    expect(isDeniedForReadOnlyImpersonation("POST", "/auth/impersonate")).toBe(true);
  });
});

describe("the ordinary visit is unchanged (AC 5)", () => {
  it("still denies exactly what it denied, and nothing more", () => {
    // The read-only rule must not have leaked into the enumeration. If it had,
    // every ordinary visit would have become read-only — a change that would
    // look like a security improvement and would break support.
    const ordinaryDenied = endpoints()
      .filter((e) => MUTATING.has(e.method))
      .filter((e) => isDeniedForImpersonation(e.method, toRoutePattern(e.path)));
    expect(ordinaryDenied.length).toBeGreaterThan(3);
    expect(
      ordinaryDenied.length,
      "an ordinary visit is denied a NAMED SET. If this reached every mutating endpoint, the " +
        "two rules had merged and support could no longer do its job",
    ).toBeLessThan(endpoints().filter((e) => MUTATING.has(e.method)).length / 4);
  });
});
