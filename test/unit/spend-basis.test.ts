import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { withoutComments as stripComments } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * Each metered ledger has ONE place its spend becomes money (M68 T68.3, #686).
 *
 * 🔴 THIS GUARD IS STRUCTURAL BECAUSE A BEHAVIOURAL ONE CANNOT EXIST, and that
 * was measured rather than assumed.
 *
 * #349 AC 6 and #686 AC 4 ask that the spend alert and the cost report agree
 * about what a period cost, and `notification-cost-report.test.ts` asserts it
 * the obvious way: it runs the alarm for real and compares its payload with the
 * report's `meta.alertBasisMinor`. That assertion was then tested against a
 * sabotage — the report's basis replaced with a SECOND call to the same
 * converter, a duplicate implementation that was arithmetically correct that
 * day — and **the entire suite stayed green**.
 *
 * Which is the honest result: comparing two numbers cannot see a second
 * implementation while it still agrees. It sees the day it stops agreeing, and
 * for a control that an uncapped-spend policy rests its whole weight on, that
 * day is a bill nobody expected.
 *
 * So what is guarded here is the SHAPE: `convertSpend` has exactly one basis
 * module per metered ledger, and every other caller is DECLARED in writing.
 * Reintroduce a second computation and this names the file that did it.
 */

const SRC = join(import.meta.dirname, "../../src");

/** The two basis functions — one per metered ledger. Their twin is each other. */
const BASIS_MODULES = [
  "services/notifications/spend-basis.ts",
  "services/automation/usage.service.ts",
].sort();

/**
 * Callers that are NOT a metered ledger's basis, each with its reason.
 *
 * 🔴 The rule above was written when every consumer was a ledger, and it read
 * "one per ledger, and every consumer goes through them". M67 produced the case
 * that separates those two clauses: a report that converts ORDER REVENUE across
 * currencies. It is not a ledger and has no basis to duplicate — routing it
 * through `spend-basis.ts` would put revenue conversion inside the notification
 * ledger, which is the coupling this file's own split exists to prevent.
 *
 * So the invariant is restated exactly, and it loses no teeth: the converter is
 * still called from nowhere undeclared, a THIRD ledger basis still cannot
 * appear without argument, and a new entry here still fails the suite until
 * somebody writes down why the caller is not a ledger. What it stops doing is
 * forcing an unrelated consumer to reimplement the conversion — which is the
 * outcome the rule was written to prevent, not to cause.
 */
const DECLARED_OTHER_CALLERS: Record<string, string> = {
  "services/automation/suggestion-quality.service.ts":
    "#366: what one assist action cost over the ledger's whole life, not what a period cost the " +
    "instance. It is compared with no threshold and no report, and it answers the unconverted " +
    "sums beside the converted one.",
  "services/reports/definitions/margin.reports.ts":
    "M67 T67.3 (#400) — converts order REVENUE, not a metered ledger's spend. It reuses the " +
    "converter precisely so #686's rule about naming unconvertible rows rather than dropping " +
    "or coercing them holds for revenue too; a second implementation is what this guard exists " +
    "to catch, and this is the opposite of one.",
};

/** Everything legitimately allowed to call it, ledger or not. */
const DECLARED_CALLERS = [...BASIS_MODULES, ...Object.keys(DECLARED_OTHER_CALLERS)].sort();

/** Where `convertSpend` itself lives, which of course mentions its own name. */
const DEFINITION = "services/currency/spend-conversion.ts";

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

/**
 * A CALL, not a mention.
 *
 * Comments are stripped first, because both policy notes in this area NAME
 * `convertSpend()` in prose — correctly, and they should keep doing so. A guard
 * that counted those would be answered by rewording a comment, which is the
 * kind of rule that gets deleted rather than obeyed.
 */
const CALLS = /(?<![\w.])convertSpend\s*\(/;
const withoutComments = stripComments;
const calls = (file: string) => CALLS.test(withoutComments(readFileSync(file, "utf8")));

describe("one converter, called from one place per ledger (#686 AC 4)", () => {
  const files = sourceFiles(SRC);

  it("reads a real tree, so the assertions below are not vacuous", () => {
    // Without this, a broken walk makes every rule pass by finding nothing.
    expect(files.length).toBeGreaterThan(500);
    expect(files.some((f) => f.endsWith(DEFINITION))).toBe(true);
    // And a file that only MENTIONS it in prose is not counted — the two policy
    // notes do exactly that, and this is the assertion that says so.
    expect(calls(join(SRC, "services/notifications/limits.ts"))).toBe(false);
  });

  it("🔒 the converter is called only from declared modules, one basis per metered ledger", () => {
    const callers = files
      .filter((file) => calls(file))
      .map((file) => relative(SRC, file))
      .filter((file) => file !== DEFINITION)
      .sort();

    // Named, not counted. A count says "three" when the three are the wrong
    // three, and the failure message has to say WHICH file to argue about.
    expect(callers).toEqual(DECLARED_CALLERS);
  });

  it("🔒 every declared non-ledger caller states a reason, and still calls it", () => {
    // The ratchet, in both directions. An entry that stopped calling the
    // converter is a stale exemption quietly widening the rule for the next
    // file that lands on that path, and a reason nobody wrote is not a
    // decision — it is the permission slip this guard exists to refuse.
    for (const [module, reason] of Object.entries(DECLARED_OTHER_CALLERS)) {
      expect(BASIS_MODULES, `${module} is a ledger basis, not an exception`).not.toContain(module);
      expect(calls(join(SRC, module)), `${module} no longer calls it — drop the entry`).toBe(true);
      expect(reason.length, `${module} needs a real reason`).toBeGreaterThan(60);
    }
  });

  it("🔒 and each of those really does call it, so the rule is not satisfied by nobody", () => {
    for (const module of BASIS_MODULES) {
      expect(calls(join(SRC, module)), `${module} must call it`).toBe(true);
    }
  });
});
