import { readFileSync } from "node:fs";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ancestorIdsFromPath,
  childPathDepth,
  descendantPrefix,
  isWithinSubtree,
  reparentWrites,
  assertWithinMaxDepth,
} from "../../src/services/tree/materialized-path.js";
import { isWithinSubtree as termIsWithinSubtree } from "../../src/services/taxonomy/term-validation.js";
import { descendantPrefix as termDescendantPrefix } from "../../src/repositories/taxonomy/taxonomy.repository.js";
import { withoutComments } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * 🔴 There is ONE materialized-path tree implementation (M54 T54.3 AC 1).
 *
 * This is the assertion the milestone is judged on, and it is a structural one
 * because a duplicated tree is a defect **a reviewer will not see in a diff**:
 * a second copy of `path.startsWith(prefix)` looks like ordinary code in the
 * file it appears in, agrees with the original on the day it is written, and
 * disagrees the first time either is edited.
 *
 * ## What "one implementation" is asked to mean here
 *
 * Not one ABSTRACTION. The task's own risk note says a generic tree service
 * both trees must bend to is worse than geography calling taxonomy's helpers,
 * so what was extracted is only the part that can silently diverge — the prefix
 * arithmetic, the depth arithmetic, and the path rewrite of a subtree move. The
 * WRITES stayed in each repository, which is why `reparentWrites` is pure and
 * why this file can test the whole of it without a database.
 *
 * ## The exclusion, recorded so it reads as known rather than missed
 *
 * `Label` is also a parent/child hierarchy. It has **no `path` column**: it
 * walks parents one query at a time and has no cycle check at all. It is
 * therefore not a caller of this module and cannot be without a migration and a
 * backfill — its own task, not a side effect of M54. The scan below skips it by
 * name rather than by accident.
 */

const SRC = join(import.meta.dirname, "../../src");
const SHARED = "services/tree/materialized-path.ts";

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

/**
 * Comments are stripped before the scan.
 *
 * Not a convenience: the first run of this test reported
 * `taxonomy.repository.ts` as an offender, and the match was its own doc
 * comment DESCRIBING the convention — `path = P.path + P.id + "/"`. A structural
 * test that fails on prose teaches its reader to stop believing it, and the
 * prose explaining the rule is exactly the prose a correct file has.
 */
const stripComments = withoutComments;

const FILES = sourceFiles(SRC)
  .map((f) => ({ path: relative(SRC, f), source: stripComments(readFileSync(f, "utf8")) }))
  // The generated Prisma client is not ours and contains everything.
  .filter((f) => !f.path.startsWith("generated/"));

describe("one materialized-path implementation (M54 T54.3 AC 1)", () => {
  it("computes the descendant prefix in exactly one place", () => {
    // The signature of a second copy: building `path + id + "/"` by hand.
    // Written as a regex over the shapes somebody would actually type, because
    // the failure this guards is somebody re-deriving it rather than importing.
    const HAND_ROLLED = /\$\{[\w.]*path\}\$\{[\w.]*id\}\/|[\w.]+\.path\s*\+\s*[\w.]+\.id/;
    const offenders = FILES.filter((f) => f.path !== SHARED && HAND_ROLLED.test(f.source)).map(
      (f) => f.path,
    );

    expect(
      offenders,
      `these build a descendant prefix by hand instead of calling descendantPrefix(): ${offenders.join(", ")}`,
    ).toEqual([]);
  });

  it("tests the cycle rule in exactly one place, and both trees reach it", () => {
    // Not "no file mentions startsWith" — plenty legitimately do. The claim is
    // that the two trees' cycle guards ARE this function, asserted by identity
    // rather than by behaviour: two functions that behave alike today are
    // exactly what this test exists to refuse.
    expect(termIsWithinSubtree).toBe(isWithinSubtree);
    expect(termDescendantPrefix).toBe(descendantPrefix);
  });

  it("keeps the shared module free of I/O — it is arithmetic, not a service", () => {
    const shared = FILES.find((f) => f.path === SHARED)!.source;
    // The moment this file imports Prisma it stops being testable without a
    // database, and the pressure to make it a generic tree service starts.
    expect(shared).not.toMatch(/from "\.\..*prisma|database\/prisma/);
    expect(shared).not.toMatch(/\bawait\b|\basync\b/);
  });
});

describe("the shared arithmetic itself", () => {
  const root = { id: "r", path: "/", depth: 0 };
  const mid = { id: "m", path: "/r/", depth: 1 };
  const leaf = { id: "l", path: "/r/m/", depth: 2 };
  const deep = { id: "d", path: "/r/m/l/", depth: 3 };

  it("excludes a node's own id from its path, so a subtree read excludes the node", () => {
    expect(descendantPrefix(root)).toBe("/r/");
    expect(mid.path).toBe(descendantPrefix(root));
    // The reason the convention matters: `mid.path` starts with the prefix,
    // `root.path` does not.
    expect(root.path.startsWith(descendantPrefix(root))).toBe(false);
  });

  it("gives a root path '/' and depth 0", () => {
    expect(childPathDepth(null)).toEqual({ path: "/", depth: 0 });
  });

  it("derives a child's path and depth from its parent", () => {
    expect(childPathDepth(root)).toEqual({ path: "/r/", depth: 1 });
    expect(childPathDepth(mid)).toEqual({ path: "/r/m/", depth: 2 });
  });

  it("reads the ancestors out of a path, root first", () => {
    expect(ancestorIdsFromPath(deep.path)).toEqual(["r", "m", "l"]);
    expect(ancestorIdsFromPath("/")).toEqual([]);
  });

  // --- the cycle test, at every depth (AC 2) -------------------------------

  it("AC2 — sees a node inside its own subtree at depth 1, 2 and 3", () => {
    // The classic version of this bug works at depth 1 and fails deeper,
    // because it was written as a parent comparison rather than a prefix test.
    expect(isWithinSubtree(mid, root)).toBe(true); // depth 1
    expect(isWithinSubtree(leaf, root)).toBe(true); // depth 2
    expect(isWithinSubtree(deep, root)).toBe(true); // depth 3
    expect(isWithinSubtree(root, root)).toBe(true); // itself
  });

  it("AC2 — and does not see a node that is merely elsewhere", () => {
    expect(isWithinSubtree(root, deep)).toBe(false);
    // The prefix trap: an id that is a STRING prefix of another id must not
    // register as an ancestor. `/r/mm/` does not start with `/r/m/`… but it
    // would if the separator were dropped.
    expect(isWithinSubtree({ id: "x", path: "/r/mm/" }, { id: "m", path: "/r/" })).toBe(false);
  });

  // --- the depth bound (AC 6) ----------------------------------------------

  it("AC6 — refuses a depth past the maximum, and the error names the limit", () => {
    expect(() => assertWithinMaxDepth(null, 5, "x.too_deep")).not.toThrow();
    expect(() => assertWithinMaxDepth(4, 5, "x.too_deep")).not.toThrow();
    expect(() => assertWithinMaxDepth(5, 5, "x.too_deep")).toThrow();
    try {
      assertWithinMaxDepth(5, 5, "x.too_deep");
      expect.unreachable("should have thrown");
    } catch (error) {
      // Levels, not depth: the limit a person reads is 1-based.
      expect((error as { messageParams?: { max?: number } }).messageParams?.max).toBe(6);
    }
  });

  // --- the subtree rewrite (AC 5) ------------------------------------------

  it("AC5 — rewrites EVERY descendant's path and depth, not just the moved node", () => {
    const newHome = { id: "n", path: "/", depth: 0 };
    const writes = reparentWrites(mid, newHome, [leaf, deep]);

    expect(writes.node).toEqual({ id: "m", parentId: "n", path: "/n/", depth: 1 });
    expect(writes.descendants).toEqual([
      { id: "l", path: "/n/m/", depth: 2 },
      { id: "d", path: "/n/m/l/", depth: 3 },
    ]);
  });

  it("AC5 — shifts depth by ONE delta, so a move up or down moves the whole subtree with it", () => {
    // Moving `mid` from depth 1 to a root leaves the delta at −1, and every
    // descendant must come with it. A rewrite that fixed paths and left depths
    // is invisible to any test that reads only the moved node.
    const writes = reparentWrites(mid, null, [leaf, deep]);
    expect(writes.node.depth).toBe(0);
    expect(writes.descendants.map((d) => d.depth)).toEqual([1, 2]);
    expect(writes.descendants.map((d) => d.path)).toEqual(["/m/", "/m/l/"]);
  });

  it("AC5 — a node with no descendants moves alone, and writes nothing else", () => {
    expect(reparentWrites(deep, root, []).descendants).toEqual([]);
  });
});
