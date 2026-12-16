import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A label's place in the tree is set once, and this is why that matters (#738).
 *
 * `Label` nests two levels deep and `assertDepth` enforces the bound by
 * walking up from the proposed parent. There is no cycle check anywhere, and
 * the hierarchy is safe today for one reason only: **there is no re-parent
 * path**. `createLabel` is the sole writer of `parentId` — there is no
 * `updateLabel` at all — so the tree can only ever be built downwards, and a
 * tree built downwards cannot contain a cycle.
 *
 * That is an accident of what has not been built yet, and this test is what
 * turns it into a decision.
 *
 * ## What breaks the moment a re-parent exists
 *
 * `assertDepth` would not catch the cycle, and it would not fail either — it
 * would ACCEPT the move. Moving `A` under its own descendant `D` walks upward
 * from `D`, reaches `A`, reaches `A`'s current parent, and terminates at the
 * root within the depth bound. The cycle exists only AFTER the write, and the
 * next walk through it terminates on `MAX_LABEL_DEPTH` — reporting
 * `label.too_deep` about a tree whose real defect is that it has no top.
 *
 * A real check is the prefix test `isWithinSubtree` in
 * `services/tree/materialized-path.ts`, which `Term` and `Division` both use.
 * `Label` cannot: it has `parentId` and no `path` column, which is exactly why
 * M54 T54.3 left it out of that module and recorded the exclusion rather than
 * quietly extending it.
 *
 * So: adding a re-parent to `Label` is a migration (a `path` column and its
 * backfill) plus a cycle check, not a new endpoint. This test fails first, and
 * its message says so.
 */

const LABEL_SERVICE = "src/services/labels/label.service.ts";

/** Every `.ts` under `src/`, excluding tests and generated code. */
function sourceFiles(dir = "src"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === "generated") continue;
      out.push(...sourceFiles(path));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** Calls that WRITE a Label row, as `file → the call's text`. */
function labelWrites(): { file: string; call: string }[] {
  const out: { file: string; call: string }[] = [];
  for (const file of sourceFiles()) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /(?:prisma|tx)\.label\.(create|createMany|update|updateMany|upsert)\(([\s\S]{0,600}?)\n\s*\}\);/g,
    )) {
      out.push({ file, call: match[0] });
    }
  }
  return out;
}

describe("a label's parent is written once, by one function (#738)", () => {
  const writes = labelWrites();

  it("finds the writes — the scanner, before the verdict", () => {
    // Without this, a regex that matched nothing would make the rule below
    // pass over an empty corpus, which is the failure this repository has met
    // more than once.
    expect(writes.length, "no Label write found at all — the scanner is broken").toBeGreaterThan(0);
    expect(writes.some((w) => w.file === LABEL_SERVICE && w.call.includes("parentId"))).toBe(true);
  });

  it("nothing but createLabel writes parentId", () => {
    const offenders = writes
      .filter((w) => w.call.includes("parentId"))
      .filter((w) => !(w.file === LABEL_SERVICE && w.call.includes("prisma.label.create(")));
    expect(
      offenders.map((w) => w.file),
      "a second writer of `Label.parentId`. `assertDepth` is a DEPTH check, not a cycle check — " +
        "it walks up from the proposed parent and would accept a move under a descendant, " +
        "leaving a tree with no top that the next walk reports as `label.too_deep`. A re-parent " +
        "needs a real cycle check first, which means giving Label the `path` column " +
        "`isWithinSubtree` reads (M54 T54.3) — a migration, not an endpoint.",
    ).toEqual([]);
  });

  it("and the one writer checks the depth before it writes", () => {
    const source = readFileSync(LABEL_SERVICE, "utf8");
    const createAt = source.indexOf("prisma.label.create(");
    const assertAt = source.lastIndexOf("await assertDepth(", createAt);
    expect(assertAt, "createLabel writes a parent without calling assertDepth").toBeGreaterThan(-1);
    // …and no OTHER function sits between them, which is what makes the call
    // this create's own rather than one that happens to appear above it.
    expect(source.slice(assertAt, createAt)).not.toMatch(/\nexport (async )?function /);
  });
});
