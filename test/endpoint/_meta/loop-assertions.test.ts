import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A guard that sweeps a population must report the WHOLE population (#1094).
 *
 * A hard `expect` inside a loop throws at the first failing row, so the rest
 * are never evaluated: one run names one offender. The reader fixes that row,
 * sees green, and has been told the sweep is clean when it is not — the exact
 * failure these files exist to prevent, reproduced inside the control. Wave 6
 * found it on `organization-scope-reads.test.ts`, where four broken pins were
 * reported over four runs; the census that followed found sixty such loops in
 * thirty-two guard files.
 *
 * `expect.soft` is the repair, and it is the smallest one that keeps everything
 * else still: the population, the message text and what counts as an offender
 * are all untouched, and the test still fails — it just fails with every row
 * that is wrong. Collecting offenders into an array and asserting once is the
 * other correct shape and passes this rule too, because its assertion sits
 * after the loop.
 *
 * ## What counts as a loop
 *
 * `for`, `for…of`, `for…in`, `while`, `do`, and a callback handed to an
 * iterating array method (`forEach`, `map`, `filter`, …). A loop that
 * GENERATES cases — `for (…) it(…, () => expect(…))` — is not one: the
 * assertion is inside the case's callback, which is a function boundary, and
 * each generated case reports on its own.
 *
 * Parsed with the TypeScript compiler rather than matched by pattern, because
 * the textual scanners in this directory have twice been fooled by a comment —
 * and a loop boundary is a brace-depth question a regex answers badly.
 */

const GUARD_DIRS = ["test/endpoint/_meta", "test/endpoint/_conformance"];

/** Array methods whose callback runs once per element. */
const ITERATING_METHODS = new Set([
  "every",
  "filter",
  "find",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "some",
]);

function isLoopStatement(node: ts.Node): boolean {
  return (
    ts.isForStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node)
  );
}

function isFunctionLike(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node)
  );
}

/**
 * The loop an assertion runs inside, or null.
 *
 * Walks outwards and stops at the first function boundary: past it, the
 * assertion runs when THAT function is called, which is a separate question —
 * unless the function is itself the per-element callback of an iterating
 * method, in which case the call is the loop.
 */
function enclosingLoop(node: ts.Node): ts.Node | null {
  for (let current = node.parent; current; current = current.parent) {
    if (isLoopStatement(current)) return current;
    if (!isFunctionLike(current)) continue;
    const call = current.parent;
    if (!call || !ts.isCallExpression(call)) return null;
    if (!call.arguments.some((argument) => argument === current)) return null;
    const callee = call.expression;
    if (ts.isPropertyAccessExpression(callee) && ITERATING_METHODS.has(callee.name.text)) {
      return call;
    }
    return null;
  }
  return null;
}

/** A call whose callee is the bare `expect` — not `expect.soft`, not `expect.assertions`. */
function isHardExpect(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "expect"
  );
}

/** Every hard assertion inside a loop, as `file:line — the loop's first line`. */
function hardAssertionsInLoops(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (isHardExpect(node)) {
      const loop = enclosingLoop(node);
      if (loop) {
        const { line } = tree.getLineAndCharacterOfPosition(node.getStart());
        const head = source.slice(loop.getStart(), loop.getStart() + 60).split("\n")[0];
        found.push(`${file}:${line + 1} — inside \`${head}\``);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

function guardFiles(): string[] {
  return GUARD_DIRS.flatMap((dir) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".test.ts"))
      .map((name) => join(dir, name)),
  ).sort();
}

describe("a guard that sweeps a population reports all of it (#1094)", () => {
  it("the scanner sees a hard assertion in a loop, and only there", () => {
    // Without this, a scanner that found nothing would pass the sweep below
    // for the wrong reason — the shape `lane-contract.md` names first.
    const fixture = [
      "for (const row of rows) {",
      "  expect(row.ok).toBe(true);", // 2: hard, in a for…of
      "  expect.soft(row.ok).toBe(true);", // soft — fine
      "}",
      "rows.forEach((row) => expect(row.ok).toBe(true));", // 5: hard, in a forEach callback
      "for (const row of rows) {",
      "  it(`case ${row.id}`, () => expect(row.ok).toBe(true));", // a generated case — fine
      "}",
      "expect(rows.every((row) => row.ok)).toBe(true);", // after, not inside — fine
      "while (queue.length) {",
      "  const next = queue.pop();",
      "  expect(next).toBeDefined();", // 12: hard, in a while
      "}",
      "function helper(rows) { for (const r of rows) {} return expect(rows).toHaveLength(1); }",
    ].join("\n");

    const lines = hardAssertionsInLoops("fixture.ts", fixture).map(
      (finding) => finding.split(" — ")[0],
    );
    expect(lines).toEqual(["fixture.ts:2", "fixture.ts:5", "fixture.ts:12"]);
  });

  it("no guard file asserts hard inside a loop", () => {
    const files = guardFiles();
    // The population has to be the guard directories, not an empty glob: a
    // renamed directory would otherwise make this pass on nothing.
    expect(files.length).toBeGreaterThan(80);

    const offenders = files.flatMap((file) =>
      hardAssertionsInLoops(file, readFileSync(file, "utf8")),
    );
    expect(
      offenders,
      "these guards stop at their first failing row, so one run reports one offender. Use " +
        "`expect.soft` inside the loop (and `continue` past code that needs the row to exist), or " +
        "collect the offenders and assert once after it:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });
});
