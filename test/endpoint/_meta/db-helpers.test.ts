import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * A unique violation is recognised in exactly one place (wave 3, W3.1).
 *
 * ## The count, and why it kept growing
 *
 * The first measurement said **26**: files declaring `function
 * isUniqueViolation`. Then two more turned up under the name
 * `isUniqueConstraintViolation` — **28**. Then twenty-nine more turned up with
 * no name at all, written straight into a `catch`:
 *
 * ```ts
 * if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002") {
 * ```
 *
 * **Fifty-seven sites.** The name was the one thing that varied, so a rule that
 * bans the *name* bans nothing: inlining is what people actually did, by a
 * margin, and it is also the cheapest way around a rule phrased that way.
 *
 * So the predicate here is the comparison to the literal — `"P2002"` anywhere
 * in `src/` outside the module that owns it. That is mechanical, it cannot be
 * renamed around, and it is the same shape as `password-writes.test.ts`: a
 * discipline enforced by one file is a discipline that survives its author.
 *
 * ## What the copies cost
 *
 * The five bodies were not equivalent, and three of the four admin writes in
 * **#842** have no catch at all — so a caller that loses a race gets a raw
 * Prisma error as a **500** where the contract documents 409 or 404. Nobody
 * decided those three should differ from the fourth. There was nothing to
 * import.
 */

/** The module that owns the predicate. Everything else must import from it. */
const OWNER = "src/database/unique-violation.ts";

/**
 * Files allowed to name the Prisma code directly, with the reason.
 *
 * There is exactly one, and the third test below requires each entry to be a
 * file that actually exports the predicate — an exemption whose subject has
 * moved on is an exemption that excuses the wrong file.
 */
const MAY_NAME_THE_CODE: Readonly<Record<string, string>> = {
  [OWNER]: "the predicate itself — it IS the comparison to P2002.",
};

const CODE_LITERAL = /["']P2002["']/;
/** Any local declaration of the predicate, under any of the names it has worn. */
const LOCAL_DECLARATION = /\b(?:function|const)\s+is\w*Unique\w*Violation\w*\b/;

function sourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "src"], { cwd: process.cwd(), encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.startsWith("src/generated/"));
}

/** Code lines only — the prose around a catch block explains it, and may name it. */
function codeLines(file: string): { line: string; at: number }[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line, index) => ({ line, at: index + 1 }))
    .filter(({ line }) => {
      const trimmed = line.trim();
      return !(trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*"));
    });
}

describe("the unique-violation predicate lives in one module (W3.1)", () => {
  it("nothing outside the module compares an error code to P2002", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      if (file in MAY_NAME_THE_CODE) continue;
      for (const { line, at } of codeLines(file)) {
        if (CODE_LITERAL.test(line)) offenders.push(`  ${file}:${at}  ${line.trim().slice(0, 80)}`);
      }
    }
    expect(
      offenders,
      `These re-derive "did this write lose at a unique index?" instead of importing it from\n` +
        `${OWNER}. That is how the five different bodies happened, and how three of #842's four\n` +
        `sites ended up with no catch at all. Import \`isUniqueViolation\` — or, if the handler\n` +
        `turns the error into a SPECIFIC message, \`isUniqueViolationOn(error, column)\`:\n\n` +
        `${offenders.join("\n")}\n`,
    ).toEqual([]);
  });

  it("nothing outside the module declares its own predicate, under any name", () => {
    // The name is the part that varied — `isUniqueViolation`,
    // `isUniqueConstraintViolation` — so this is the weaker of the two rules
    // and is kept for the message it gives, not for the coverage it adds.
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      if (file in MAY_NAME_THE_CODE) continue;
      for (const { line, at } of codeLines(file)) {
        if (LOCAL_DECLARATION.test(line)) offenders.push(`  ${file}:${at}  ${line.trim()}`);
      }
    }
    expect(
      offenders,
      `A local predicate re-decides what ${OWNER} already answers:\n${offenders.join("\n")}\n`,
    ).toEqual([]);
  });

  it("every exemption is a file that really owns the predicate", () => {
    for (const [file, reason] of Object.entries(MAY_NAME_THE_CODE)) {
      const source = readFileSync(file, "utf8");
      expect
        .soft(source, `${file} is exempt (“${reason}”) but exports no predicate`)
        .toMatch(/export function isUniqueViolation\(/);
    }
  });

  it("the predicate is actually used — the rule is not green by abstinence", () => {
    // 🔴 The non-vacuity check. Both rules above pass trivially if every catch
    // block stops recognising a unique violation at all, which is the one way
    // to satisfy them that makes the codebase worse. Pinned at a floor rather
    // than a number: sites will come and go, and a pinned number would fail on
    // the first honest change.
    const importers = sourceFiles().filter(
      (file) => file !== OWNER && /database\/unique-violation\.js/.test(readFileSync(file, "utf8")),
    );
    expect(
      importers.length,
      "Nothing imports the unique-violation predicate. Either the module moved, or the catches " +
        "that used to recognise a lost race have been deleted — check which before raising this floor.",
    ).toBeGreaterThanOrEqual(40);
  });
});
