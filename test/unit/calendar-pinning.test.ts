import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No production file pins a calendar with a literal (T62.2 AC 3, #405).
 *
 * Ten call sites once passed `calendar: "gregory"` as a literal, which is how
 * an instance that chose the Persian calendar got it on one surface and not
 * the others. The literals were replaced by two spellings that carry their
 * meaning: `gregorianCivilDate` in `period.ts` for arithmetic that is
 * calendar-invariant or Gregorian-native (day boundaries, `Date.UTC`
 * stepping, `zonedTimeToUtc` inputs), and `resolvedReportPeriodOptions` for
 * everything whose RESULT should follow the instance. This test is what holds
 * the tree in that state: a new literal fails here, naming the file, before a
 * review has to catch it.
 *
 * Test files are outside the corpus by definition — a fixture legitimately
 * pins a calendar, because pinning both sides is how a test distinguishes
 * them.
 *
 * The guard's own reach is asserted too, because a scan that stops seeing is
 * indistinguishable from a scan that finds nothing (lane contract §4i):
 *  - a positive control proves the pattern still matches what it exists to
 *    forbid — a regex broken by a later edit fails THAT, not silence;
 *  - the corpus must contain the files that historically held the pins;
 *  - a cheaper, wider predicate (any quoted calendar name) cross-checks the
 *    precise one, so a pin re-spelled to dodge `calendar:` still turns up.
 */

const SRC_ROOT = join(process.cwd(), "src");

/** The resolver module — the one place a calendar literal is the mechanism. */
const RESOLVER = "services/reports/period.ts";

/**
 * Where the union itself is declared since #708: in utils, so the shared list
 * contracts can spread it without utils importing a service. `period.ts`
 * re-exports it, and is still the resolver.
 */
const UNION = "utils/calendars.ts";

/**
 * Files allowed to contain a QUOTED calendar name at all, each with the
 * reason. This is the wider net's allowlist, and it is exact: a file earns a
 * line here by carrying a documented comparison, never by being convenient.
 */
const QUOTED_NAME_ALLOWLIST: Readonly<Record<string, string>> = {
  [RESOLVER]: "declares the default and the mechanism helper",
  [UNION]: "declares the union — `REPORT_CALENDARS` — and names its default in prose",
  "services/reports/schedule-cadence.ts":
    'one same-calendar fast path (`period.calendar === "gregory"`) that skips a second formatter read',
};

const PIN_RE = /calendar\s*:\s*["'`](?:gregory|persian)["'`]/g;
const QUOTED_NAME_RE = /["'`](?:gregory|persian)["'`]/g;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) return [];
    return [full];
  });
}

const files = walk(SRC_ROOT).map((full) => ({
  rel: relative(SRC_ROOT, full),
  text: readFileSync(full, "utf8"),
}));

describe("calendar pinning (T62.2 AC 3)", () => {
  it("the pattern still matches what it forbids — the guard's positive control", () => {
    // A zero-match tree and a broken regex look identical from the verdict
    // side; this is the assertion a regex edit fails instead.
    for (const sample of [
      'calendar: "gregory"',
      "calendar: 'persian'",
      "calendar:`gregory`",
      'calendar : "persian"',
    ]) {
      expect(sample).toMatch(PIN_RE);
    }
  });

  it("visits the tree it claims to guard — the corpus, by name and by size", () => {
    const names = new Set(files.map((f) => f.rel));
    // The files that held the ten original pins, and the resolver itself. A
    // walk that stops reaching any of them has stopped guarding the subject.
    for (const must of [
      RESOLVER,
      UNION,
      "services/dashboard/range.ts",
      "services/reports/series.ts",
      "services/reports/schedule-cadence.ts",
      "services/reports/report.service.ts",
      "services/reports/tax-report.service.ts",
      "services/dashboard/widgets/commerce.widgets.ts",
      "services/settings/report-settings.ts",
    ]) {
      expect(names, `corpus lost ${must}`).toContain(must);
    }
    // A floor, not a pin: it catches a walk that silently collapses without
    // objecting to ordinary growth.
    expect(files.length).toBeGreaterThan(400);
  });

  it("no production file outside the resolver pins a calendar with a literal", () => {
    const offenders = files
      .filter((f) => f.rel !== RESOLVER)
      .flatMap((f) => [...f.text.matchAll(PIN_RE)].map((m) => `${f.rel}: ${m[0]}`));
    // A period label or boundary that should follow the instance resolves
    // `PeriodOptions`; calendar-invariant arithmetic says so by calling
    // `gregorianCivilDate`. A literal is neither — it is the pin that made
    // the dashboard and the reports disagree about a month.
    expect(offenders).toEqual([]);
  });

  it("a quoted calendar name appears only where the allowlist says, once each — the wider net", () => {
    const found = new Map<string, number>();
    for (const f of files) {
      const count = [...f.text.matchAll(QUOTED_NAME_RE)].length;
      if (count > 0) found.set(f.rel, count);
    }
    const unexpected = [...found.keys()].filter((rel) => !(rel in QUOTED_NAME_ALLOWLIST));
    expect(unexpected).toEqual([]);
    // The non-resolver allowlisted file carries exactly its one documented
    // comparison; a second quoted use there must argue its way in here.
    expect(found.get("services/reports/schedule-cadence.ts")).toBe(1);
    // And the resolver and the union actually contain their declarations —
    // reach, not trust. The union's two names are its whole content.
    expect(found.get(RESOLVER) ?? 0).toBeGreaterThanOrEqual(4);
    expect(found.get(UNION) ?? 0).toBeGreaterThanOrEqual(2);
  });
});
