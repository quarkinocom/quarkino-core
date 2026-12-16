import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The effect ledger has exactly one writer (M50 T50.4, #285 AC 8).
 *
 * The whole claim of #285 is that "a new effect is recorded with no extra work
 * at its call site" — the ledger hangs off the registry's EXECUTION PATH, not
 * off each effect's body. That is a property of where the code lives, so it is
 * asserted over the code rather than by running one effect and hoping the next
 * author notices the pattern.
 *
 * An effect that wrote its own row would look harmless and would break three
 * things at once: it could write a row for work that then rolled back, it could
 * write a second row for a run the executor already recorded, and it would make
 * the next effect's author believe writing one is their job.
 *
 * The file list is DERIVED — every `.ts` under the two effect directories — so
 * an effects file added later is covered without anybody remembering to add it.
 */

/** Where order and claim effect handlers live. */
const EFFECT_ROOTS = ["src/services/order/workflow", "src/services/order/claim"];

/** The only files allowed to name the ledger. */
const WRITERS = [
  "src/services/order/workflow/effect-ledger.ts",
  "src/services/order/workflow/transition.service.ts",
];

function tsFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsFilesUnder(path);
    return entry.isFile() && path.endsWith(".ts") ? [path] : [];
  });
}

describe("the order effect ledger has one writer (#285 AC 8)", () => {
  const files = EFFECT_ROOTS.flatMap((root) => tsFilesUnder(root));

  it("finds the effect sources it is meant to be policing", () => {
    // Guards the guard: a scanner that found nothing would pass every
    // assertion below without having looked at anything.
    expect(files.length).toBeGreaterThan(8);
    expect(files).toContain("src/services/order/workflow/effects.ts");
    expect(files).toContain("src/services/order/claim/effects.ts");
    for (const writer of WRITERS) expect(statSync(writer).isFile()).toBe(true);
  });

  it("is written by the executor and the ledger module, and by nothing else", () => {
    const offenders = files
      .filter((path) => !WRITERS.includes(path))
      .filter((path) => {
        const source = readFileSync(path, "utf8");
        return /orderEffectRun|recordEffectRun|order_effect_runs/.test(source);
      });

    expect(
      offenders,
      "an effect must not write its own ledger row (#285 AC 8). The executor " +
        "records every run in `transition.service.ts`, which is what makes a new " +
        "effect recorded with no work at its call site — and what stops a row " +
        "surviving a rollback its effect did not.",
    ).toEqual([]);
  });

  it("records a run from each of the three loops, and from no fourth place", () => {
    const executor = readFileSync("src/services/order/workflow/transition.service.ts", "utf8");
    // PRE, EFFECT and POST each appear; `guard` deliberately does not, and a
    // fourth kind arriving here would mean the enum and the executor disagree.
    for (const kind of ["PRE", "EFFECT", "POST"]) {
      expect(executor).toContain(`kind: "${kind}"`);
    }
    expect(executor).not.toContain('kind: "GUARD"');
  });
});
