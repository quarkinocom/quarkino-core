import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, sourceFiles } from "./org-scope-predicates.js";

/**
 * Every audit row can say WHICH records it is about (#947).
 *
 * 🔴 `bulk.service.ts` wrote one summary row per batch carrying
 * `{ processed, succeeded, failed }` — no ids, no `targetId` — justified by a
 * comment reading *"(each record was audited by its delegate)"*. **No bulk
 * handler calls `recordAudit`**, all nine delegate to services, and those
 * services contain no audit calls either: in this codebase the per-record row
 * is written by the CONTROLLER, and the bulk path does not go through one.
 * Three leads closed, two of them in one batch, left a log that could attribute
 * exactly one of the three.
 *
 * The summary answers "somebody closed two leads". It cannot answer the
 * questions an audit log is kept for — which two, and, when a batch partially
 * fails, which of the ids in `results` were the ones that changed. Two batches
 * of two, run a minute apart by different admins, are indistinguishable
 * afterwards. A privileged mass mutation is the case an audit log most needs to
 * answer, and it was the case it answered least.
 *
 * ## The rule, and why it is a census rather than a phrase match
 *
 * W7.25 AC4 asks for a guard that "audited by its delegate" is not claimed
 * where the delegate has no `recordAudit` call. A phrase match would catch that
 * one sentence and nothing else — and the sentence was a symptom. Measuring
 * first found **185 audit sites, 3 without a `targetId`**, one of them the
 * repository's own helper and one a test: the real population is one row, and
 * it is the shape rather than the wording that is checkable.
 *
 * So: an audit row either carries a `targetId`, or it is declared below with
 * the metadata field that names its subjects — and that field must actually
 * appear in the call. A row that can name neither is a row nobody can act on.
 *
 * ## 🔴 What this cannot see, stated
 *
 * It reads the call's SOURCE, so it checks that the field is written, not that
 * it is populated. Replacing `applied: results.filter(…)` with `applied: []`
 * leaves this rule green — measured, by sabotage. The population is the
 * behavioural half's job: `test/endpoint/admin/bulk.test.ts` S1/S1b/S2 all turn
 * red on that same edit. Saying so here rather than leaving a reader to
 * discover it is the difference between a bound and a blind spot.
 */

/** Balance-scan a call's arguments from its opening parenthesis. */
function argumentsOf(source: string, open: number): string {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "(") depth += 1;
    else if (source[index] === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  return "";
}

const lineOf = (source: string, index: number) => source.slice(0, index).split("\n").length;

interface AuditSite {
  where: string;
  body: string;
}

/** The audit module's own implementation, which writes rather than calls. */
const IS_THE_WRITER = /(audit\.service|audit-log\.repository)\.ts$/;

function auditSites(): AuditSite[] {
  const found: AuditSite[] = [];
  for (const file of sourceFiles()) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    // The entry point and the repository behind it take `targetId` as a
    // parameter; they are where a row is written, not a place one is decided.
    if (IS_THE_WRITER.test(file)) continue;
    const relative = file.replace(`${REPO_ROOT}/`, "");
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/\b(?:recordAudit|createAuditLog)\s*\(/g)) {
      found.push({
        where: `${relative}:${lineOf(source, match.index)}`,
        body: argumentsOf(source, match.index + match[0].length - 1),
      });
    }
  }
  return found;
}

/**
 * Audit calls with no `targetId`, and the metadata field that names the subject
 * instead. The value is the field the row must carry.
 *
 * Keyed by file rather than by line, so an edit above does not silently move a
 * row off its justification.
 */
const NAMES_ITS_SUBJECTS: Readonly<Record<string, string>> = {
  // The batch acts on many records, so there is no single `targetId` to carry.
  // `applied` is the list that changed — see the note at the call.
  "src/services/admin/bulk.service.ts": "applied",
};

describe("an audit row can name what it is about (#947)", () => {
  const sites = auditSites();

  it("🔴 finds the audit call sites it is meant to be scanning", () => {
    // A census that matched nothing would report a clean bill of health.
    expect(sites.length, "no audit call sites found").toBeGreaterThan(100);
  });

  it("🔴 every audit row carries a targetId, or declares what names its subjects", () => {
    const offenders = sites
      .filter((site) => !site.body.includes("targetId"))
      .filter((site) => !(site.where.split(":")[0]! in NAMES_ITS_SUBJECTS))
      .map((site) => site.where);
    expect(
      offenders,
      "an audit row carries no `targetId` and is not declared in NAMES_ITS_SUBJECTS. A row " +
        "nobody can attribute is the case #947 is about: a bulk close of two leads that the log " +
        "cannot tell from any other.\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("🔴 and a declared row really does carry the field it claims", () => {
    // Without this the declaration above is a promise rather than a check, and
    // the row could go back to counts alone with the entry still sitting here.
    for (const [file, field] of Object.entries(NAMES_ITS_SUBJECTS)) {
      const site = sites.find((entry) => entry.where.startsWith(`${file}:`));
      expect.soft(site, `${file} declares an attribution but has no audit call`).toBeDefined();
      if (!site) continue;
      expect.soft(site.body, `${file} does not write ${field}`).toContain(`${field}:`);
    }
  });

  it("🔴 no false justification sits above an unattributable row (AC4)", () => {
    // 🔴 AC4 asked for a guard that "audited by its delegate" is not claimed
    // where the delegate has no `recordAudit` call. Written as a phrase match
    // over `src/` it produced two hits and both were wrong: this repair's own
    // note, which quotes the sentence it removed, and
    // `export-schedule.controller.ts`, whose "a firing is audited by the run
    // itself" is followed immediately by the sentence explaining that the
    // deliveries are `ExportScheduleRun` ROWS and why those are the better
    // history. **A phrase match cannot tell a claim from an explanation.**
    //
    // So the rule is narrowed to the shape #947 actually had: a deferral
    // written directly above a row that cannot name its own subjects. That is
    // what made the defect survive review — the sentence read as a reason.
    const DEFERRAL = /audited by (?:its|their|the) \w+|audited elsewhere|recorded by its \w+/i;
    const offenders: string[] = [];
    for (const site of sites) {
      if (site.body.includes("targetId")) continue;
      const file = site.where.split(":")[0]!;
      const source = readFileSync(join(REPO_ROOT, file), "utf8");
      const at = source.indexOf(site.body);
      const above = source.slice(Math.max(0, at - 1200), at);
      // A quoted occurrence is the claim being recalled, not made.
      const unquoted = above
        .split("\n")
        .filter((line) => !line.includes('"'))
        .join("\n");
      if (DEFERRAL.test(unquoted)) offenders.push(site.where);
    }
    expect(
      offenders,
      "a comment defers the detail to a delegate, directly above a row that carries no " +
        "`targetId`. #947 is what that claim was worth: no bulk handler calls `recordAudit` and " +
        "neither do the services they delegate to.\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("🔴 the positive control — both rules find the shape #947 actually had", () => {
    const before = `
  // One summary audit for the batch (each record was audited by its delegate).
  await recordAudit({
    actorId: actor.id,
    action: \`bulk.\${resource}.\${def.action}\`,
    targetType: resource,
    metadata: { processed: ids.length, succeeded, failed },
  });
`;
    // The census half: no targetId, and nothing naming the subjects.
    const body = argumentsOf(before, before.indexOf("recordAudit(") + "recordAudit".length);
    expect(body.includes("targetId")).toBe(false);
    expect(body.includes("applied:")).toBe(false);
    // The comment half.
    expect(/audited by (?:its|their|the) \w+/i.test(before)).toBe(true);

    // …and neither fires on the repaired call.
    const after = readFileSync(join(REPO_ROOT, "src/services/admin/bulk.service.ts"), "utf8");
    const repaired = auditSites().find((site) =>
      site.where.startsWith("src/services/admin/bulk.service.ts:"),
    );
    expect(repaired!.body).toContain("applied:");
    expect(repaired!.body).toContain("failures:");
    // The old sentence survives only inside quotation marks, as history.
    for (const match of after.matchAll(/audited by (?:its|their|the) \w+/gi)) {
      const line = after.slice(
        after.lastIndexOf("\n", match.index) + 1,
        after.indexOf("\n", match.index),
      );
      expect.soft(line, "the removed claim must be quoted where it is recalled").toContain('"');
    }
  });
});
