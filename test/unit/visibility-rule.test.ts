import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  entryDeclaration,
  isVisible,
  isVisibleDeclared,
  normaliseEntitlement,
  type VisibilityDeclaration,
} from "../../src/services/membership/content-gate.js";
import type { ResolvedEntitlements } from "../../src/services/membership/entitlement.service.js";

/**
 * One visibility rule, general enough to be reused (M63 T63.2, #522).
 *
 * `isVisible` already answered "who may see this, and when". It just could not
 * be asked about anything but an entry: both declarations were read out of a
 * `data` blob by string key, so a block, a rail or anything else had to fake an
 * entry to be answered — which is AC 7's definition of the refactor not having
 * happened.
 *
 * The entry behaviour is unchanged and its own suites assert that. What is here
 * is the generalisation and the thing #114 cares about: that there is exactly
 * ONE implementation of the decision, not one abstraction over two.
 */

const REPO_ROOT = join(import.meta.dirname, "../..");
const GATE = "src/services/membership/content-gate.ts";

function held(keys: string[], graceBoundary: Date | null = null): ResolvedEntitlements {
  return { keys: new Set(keys), graceBoundary, inGrace: graceBoundary !== null };
}

const PUBLIC: VisibilityDeclaration = {};

describe("a caller that is not an entry can be answered (AC 2, AC 7)", () => {
  it("takes a declaration and nothing entry-shaped", () => {
    // The type is the assertion: no `data`, no JSON, nothing a block would have
    // to invent. A `data: unknown` parameter that non-entries must fake is the
    // refactor not having happened.
    const declaration: VisibilityDeclaration = { requires: "content.read" };
    expect(isVisibleDeclared(declaration, held([]))).toBe(false);
    expect(isVisibleDeclared(declaration, held(["content.read"]))).toBe(true);
  });

  it("answers a declaration with nothing declared", () => {
    expect(isVisibleDeclared(PUBLIC, held([]))).toBe(true);
  });

  it("refuses inside an early-access window, and opens after it", () => {
    const window = new Date("2026-06-01T00:00:00Z");
    const declaration: VisibilityDeclaration = { earlyAccessUntil: window };
    expect(isVisibleDeclared(declaration, held([]), new Date("2026-05-31T23:59:00Z"))).toBe(false);
    expect(
      isVisibleDeclared(
        declaration,
        held(["content.early_access"]),
        new Date("2026-05-31T23:59:00Z"),
      ),
    ).toBe(true);
    expect(isVisibleDeclared(declaration, held([]), new Date("2026-06-01T00:01:00Z"))).toBe(true);
  });

  it("applies D48.2's grace boundary to a declaration, exactly as to an entry", () => {
    const boundary = new Date("2026-06-01T00:00:00Z");
    const entitlements = held(["content.read"], boundary);
    // Reachable if it was published BEFORE the boundary, not after: a lapsing
    // member keeps what they could already reach and gains nothing new.
    expect(
      isVisibleDeclared(
        { requires: "content.read", publishedAt: new Date("2026-05-01T00:00:00Z") },
        entitlements,
      ),
    ).toBe(true);
    expect(
      isVisibleDeclared(
        { requires: "content.read", publishedAt: new Date("2026-07-01T00:00:00Z") },
        entitlements,
      ),
    ).toBe(false);
    // …and only for GATED things. An ungated block published after the
    // boundary is not membership content and grace has no opinion about it.
    expect(isVisibleDeclared({ publishedAt: new Date("2027-01-01") }, entitlements)).toBe(true);
  });
});

describe("🔒 the deliberate fail-open survived the refactor, and now reaches everybody (AC 5)", () => {
  it("an undeclared key reads as public", () => {
    // Was true only for entries, because the check lived in the entry reader.
    // It is the shared path's now — a block declaring a typo'd key is public,
    // not permanently unreachable with no error anywhere.
    expect(normaliseEntitlement("not_a_registered_key")).toBeNull();
    expect(isVisibleDeclared({ requires: "not_a_registered_key" }, held([]))).toBe(true);
  });

  it("keeps its reason where a refactor would lose it", () => {
    const source = readFileSync(join(REPO_ROOT, GATE), "utf8");
    // AC 5 asks for the COMMENT to survive, not just the behaviour: a
    // deliberate fail-open with no explanation is one somebody fixes.
    const doc = source.slice(0, source.indexOf("export function normaliseEntitlement"));
    expect(doc).toContain("fails\n * open");
    expect(doc).toContain('Do not "fix" this');
  });
});

describe("the entry path is unchanged (AC 1, AC 4)", () => {
  it("still reads its declaration out of `data`", () => {
    const item = { data: { requires_entitlement: "content.read" }, publishedAt: new Date() };
    expect(entryDeclaration(item).requires).toBe("content.read");
    expect(isVisible(item, held([]))).toBe(false);
    expect(isVisible(item, held(["content.read"]))).toBe(true);
  });

  it("forwards rather than deciding again", () => {
    // The two must be the same answer by construction, not by agreement.
    const item = { data: { early_access_until: "2030-01-01T00:00:00Z" }, publishedAt: new Date() };
    for (const keys of [[], ["content.early_access"]]) {
      expect(isVisible(item, held(keys))).toBe(
        isVisibleDeclared(entryDeclaration(item), held(keys)),
      );
    }
  });
});

describe("🔴 exactly one implementation of the decision (AC 3)", () => {
  /** Every `.ts` under src, so a new file cannot escape by being new. */
  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return entry.name.endsWith(".ts") ? [full] : [];
    });
  }

  const files = walk(join(REPO_ROOT, "src"));

  it("visits enough of the tree to mean something", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.map((f) => relative(REPO_ROOT, f))).toContain(GATE);
  });

  it("nobody else compares a reader's grace boundary against a publication date", () => {
    // #114's argument, quoted in this module's own header: a gate checked in
    // four places is a gate with four bugs. The fingerprint is the THIRD
    // refusal — D48.2's boundary comparison — because it is the one a second
    // implementation is most likely to get subtly wrong or omit entirely, and
    // omitting it reads as a working gate.
    //
    // `collection-read.service.ts` names `graceBoundary` as a FIELD when it
    // builds an empty entitlement set for a visitor; that is constructing the
    // input, not making the decision, which is why the pattern is the
    // comparison and not the word.
    const offenders = files
      .filter((file) => relative(REPO_ROOT, file) !== GATE)
      .filter((file) => /graceBoundary\s*(!==|===|<|>)/.test(readFileSync(file, "utf8")))
      .map((file) => relative(REPO_ROOT, file));
    expect(
      offenders,
      "these decide visibility themselves instead of asking `isVisibleDeclared`",
    ).toEqual([]);
  });

  it("nobody else tests for the early-access entitlement", () => {
    const offenders = files
      .filter((file) => {
        const rel = relative(REPO_ROOT, file);
        return rel !== GATE && rel !== "src/services/membership/entitlement-registry.ts";
      })
      .filter((file) =>
        /keys\.has\(\s*["']content\.early_access["']/.test(readFileSync(file, "utf8")),
      )
      .map((file) => relative(REPO_ROOT, file));
    // The registry DECLARES the key; deciding with it belongs to one place.
    expect(offenders).toEqual([]);
  });

  it("the decision is written once inside the gate too", () => {
    const source = readFileSync(join(REPO_ROOT, GATE), "utf8");
    // `isVisible` forwards. If it ever grows its own copy of the three
    // refusals, this file has two implementations that agree until they do not.
    //
    // `readableEntrySql` below it IS a second form of the decision, for the lists
    // that must count what they show. It is held to this one row by row, by
    // `test/integration/readable-entry-sql.test.ts`.
    const start = source.indexOf("export function isVisible(");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    expect(body).toContain("return isVisibleDeclared(");
    expect(body).not.toContain("graceBoundary");
  });
});
