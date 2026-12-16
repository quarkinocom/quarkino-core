import { describe, expect, it } from "vitest";
import { readFileSync, globSync } from "node:fs";
import { join } from "node:path";
import { layerGlobs } from "../../helpers/source-layers.js";

/**
 * A surface that HIDES its catalogue hides it everywhere (#998 · #1004 · #1050).
 *
 * Three routes were filed separately for the same shape, on three different
 * services, and each read as a small local inconsistency:
 *
 * - `POST /admin/report-schedules/` answered 403 for a real report the caller
 *   may not run, while every read on that surface answered 404.
 * - `POST /admin/imports/{key}` answered 403 while `GET /{key}/template`
 *   answered 404 — and the template route's own comment already named the pair
 *   an oracle.
 * - `POST /admin/timeline/nodes/{nodeId}/confirm` resolves the node before it
 *   knows which capability governs it.
 *
 * They are one property. A catalogue endpoint that publishes only what the
 * caller's grants cover withholds a SET: the definitions above their level. A
 * sibling route that answers "that key is real, but no" hands that set back one
 * guess at a time, so the hiding is worth precisely nothing. Either the whole
 * surface hides, or none of it does and the catalogue should stop pretending.
 *
 * ## The rule this file enforces
 *
 * Every place that refuses a caller by comparing their grants against a
 * DEFINITION's own `permission` must be declared here as one of:
 *
 * - **`hide`** — it answers with the same status and the same body an unknown
 *   key gets. The check is mechanical: the refusal it throws is a
 *   `NotFoundError`.
 * - **`exempt`** — with the reason it is not a catalogue answer at all.
 *
 * A new site that is declared in neither fails this test. That is the point:
 * #1004's defect was copied from a route that had already been fixed, and the
 * thing that would have caught it is a list that has to be edited.
 *
 * ## What it checks, and what it cannot
 *
 * It checks the ERROR CLASS at each site, derived from the source. It cannot
 * check that the two bodies are byte-identical — that is asserted per surface,
 * by the endpoint tests, and `report.unknown_report` carries `params: { key }`
 * for exactly that reason: the message interpolates the key, so a refusal
 * thrown without it would answer with different TEXT after being made to answer
 * with the same code.
 *
 * The population is derived from the tree rather than listed, so a new
 * `if (!holds…(grants, def.permission))` is in scope the moment it is written.
 */

const SERVICE_GLOBS = layerGlobs("services");

/**
 * The predicates that ask "does this grant set cover this definition's own
 * permission". Anything asking that question, anywhere, is a site.
 */
const PREDICATES = ["holdsReportPermission", "permissionGranted", "anyGrantCovers"];

/**
 * The registry predicates that take the WHOLE definition and read its
 * `permission` themselves (#989).
 *
 * `createImport` used to ask `anyGrantCovers(actor.grants, importer.permission)`
 * and now asks `mayImport(actor.grants, importer)` — the function the catalogue
 * asks, so the list and the run path cannot disagree. Same question, same
 * refusal, but `.permission` is no longer on the line, and the derivation below
 * went blind to it: this file's own floor ("createImport is not in the
 * population") is what said so. Recognising the form is the fix; rewriting the
 * call back to the matcher-of-its-own shape would reopen what #989 closed.
 */
const DEFINITION_PREDICATES = ["mayImport", "mayExport", "mayExportPersonal"];

type Verdict = "hide" | "exempt";

interface Declaration {
  verdict: Verdict;
  why: string;
}

/**
 * Every refusal site, with what it is and why.
 *
 * The key is `<file>:<enclosing function> → <the message key it throws>`.
 *
 * 🔴 It is not `<file>:<function>` alone, and that is not cosmetic. The first
 * version of this file keyed on the function and deduplicated — and
 * `assertWritable` contains TWO decisions: the caller's own access (hidden) and
 * a RECIPIENT's (named, deliberately, in a 400). Deduplicating dropped the
 * second one entirely, so the registry would have reported a clean tree while
 * being blind to half of one function. A census that collapses two decisions
 * into one row cannot check either.
 *
 * It is not the line number either: a site moving down its own file is not a
 * change of decision, and a key that churns on every edit above it stops being
 * read.
 */
const DECLARED: Readonly<Record<string, Declaration>> = {
  "src/services/import/import.service.ts:createImport → transfer.unknown_definition": {
    verdict: "hide",
    why: "GET /admin/imports/ answers which importers exist BY OMISSION, and the template route next door already answered 404 for a withheld key — its comment names the pair an oracle. #1004.",
  },
  "src/services/reports/report.service.ts:assertMayRun → report.unknown_report": {
    verdict: "hide",
    why: "listReports publishes only the definitions the caller's grants cover. The run endpoint is the probe that would recover the rest. #998.",
  },
  "src/services/reports/schedule.service.ts:assertWritable → report.unknown_report": {
    verdict: "hide",
    why: "Every READ on the report-schedule surface already refuses by hiding; this write was the one place that confirmed a report key was real. #998.",
  },
  "src/services/reports/schedule.service.ts:requireOwnSchedule → report_schedule.not_found": {
    verdict: "hide",
    why: "A schedule for a report the caller may not run is one whose existence is not theirs to learn. Already 404 before this wave, and the sentence this rule was generalised from.",
  },
  "src/services/reports/annotations.ts:assertMayAnnotate → report.unknown_report": {
    verdict: "hide",
    why: "Found by this census, not by an issue. An annotation route reachable with a GET was answering 403 for a report key listReports withholds — the cheapest probe of the four. #998's rule.",
  },
  "src/services/export/gate.ts:assertMayExport → transfer.unknown_definition": {
    verdict: "hide",
    why: "Found by this census. exporterCatalog filters by grants; requireVisibleExporter answers 404 for the same condition and requireOwnSchedule catches this error to rethrow one. The direct request path was the last 403. #1004's rule.",
  },
  "src/services/export/presets.ts:requireVisibleExporter → transfer.unknown_definition": {
    verdict: "hide",
    why: "The preset surface reached this conclusion first, on its own, and its comment is where the rule was written down before it had a name.",
  },

  // ---- exemptions: not a catalogue answer to the caller who chose the key ----

  "src/services/reports/schedule.service.ts:assertWritable → report_schedule.recipient_not_permitted":
    {
      verdict: "exempt",
      why: "Not the caller's own access: it refuses a RECIPIENT whose grants do not cover the report. The caller has already passed the gate above, so the key is known-real to them; what is named is a third party's permission, so the operator can fix their own list.",
    },
  "src/services/reports/schedule.service.ts:fireReportSchedule → <no throw>": {
    verdict: "exempt",
    why: "Two sites inside the worker: the creator's authority re-resolved (the schedule is DISABLED and somebody is told) and each recipient's (skipped, and named in the run's problems). Neither is an HTTP answer to a caller who chose the key.",
  },
  "src/services/reports/schedule.service.ts:evaluateAndAlert → <no throw>": {
    verdict: "exempt",
    why: "The anomaly path deciding whether a given recipient may be sent the alert. Same worker, same reasoning — nobody is probing a key.",
  },
  "src/services/reports/report-export.service.ts:runReportExport → transfer.export_forbidden": {
    verdict: "exempt",
    why: "The requester's OWN job, on a key they were permitted to use when they asked. Nothing is learned by naming the reason, and it is the one thing an operator whose access was withdrawn mid-flight can act on — without it the job fails as transfer.failed_unknown.",
  },
};

/**
 * Sites that DELEGATE the question rather than asking it.
 *
 * 🔴 These are invisible to the derivation below, and that is a failure mode
 * wave 1 recorded in its own words: an exemption registry whose every instrument
 * inspects a NODE cannot see a delegation living in an EDGE. They are written
 * down so a reader who greps for `assertMayExport` finds the answer here rather
 * than concluding the census missed five call sites.
 *
 * Each is safe for the same reason: what it delegates to is itself a declared
 * `hide` site above, so the answer is decided in one place.
 */
const DELEGATES: Readonly<Record<string, string>> = {
  "src/services/export/export.service.ts:requestExport":
    "calls assertMayExport — the direct request path, and the one #1004's rule was applied to.",
  "src/services/export/schedule.service.ts:resolveScheduleColumns":
    "calls assertMayExport at write time, through the same gate the manual export uses.",
  "src/services/export/schedule.service.ts:requireOwnExportSchedule":
    "catches assertMayExport's refusal and rethrows the schedule's own 404. Hides, by a second route.",
  "src/services/export/schedule.service.ts:listSchedulesFor":
    "a filter, not a refusal: the catch decides membership of a list.",
  "src/services/export/schedule.service.ts:fireExportSchedule":
    "the worker re-resolving the creator's authority; the schedule is disabled with a stated reason.",
};

/**
 * A surface whose vocabulary is PUBLIC, so there is no withheld set to recover.
 * These are not permission-vs-definition sites and so are not in the derived
 * population; they are written down because the same question was asked about
 * them and answered the other way, and the answer is worth keeping.
 */
const PUBLIC_VOCABULARY: Readonly<Record<string, string>> = {
  "timeline confirm (#1050)":
    "confirmTimelineNode resolves the node before the permission, because the node is what says which capability governs it. Node ids are cuids and nothing enumerates them, and the target types and kinds are public to every admin — so the only fact disclosed is 'a node with this id exists', to somebody who already has the id. Accepted, with the reason at the findUnique.",
  "timeline history (#1050 sibling)":
    "Same vocabulary, same reasoning. The read path gates first only because the target type is in its path.",
  "assist asset refusals":
    "Refuses on ASSET privacy, not on a catalogue of definitions. Nothing there is filtered by grant.",
};

interface Site {
  file: string;
  fn: string;
  /** The error class it throws, or `<no throw>` where the block skips instead. */
  throws: string;
  /** The message key it throws, which is what the caller actually sees. */
  messageKey: string;
  key: string;
}

function sourceFiles(): { file: string; source: string }[] {
  return globSync(SERVICE_GLOBS, { cwd: process.cwd() })
    .filter((f) => !f.endsWith(".test.ts"))
    .map((f) => ({ file: f, source: readFileSync(join(process.cwd(), f), "utf8") }));
}

/** The nearest `function <name>` declaration above an offset. */
function enclosingFunction(source: string, at: number): string {
  const before = source.slice(0, at);
  const matches = [...before.matchAll(/(?:^|\n)(?:export )?(?:async )?function (\w+)/g)];
  return matches.length > 0 ? matches[matches.length - 1]![1]! : "<top-level>";
}

/**
 * Every place a definition's own `permission` is compared against a grant set
 * in a refusing position.
 *
 * A `return` of the comparison is a PREDICATE (`mayExport`, the registry
 * filters) and is not a refusal; a bare `continue` is a filter. Only a negated
 * test is matched, which is the shape every refusal in the tree has.
 */
function sites(): Site[] {
  const found = new Map<string, Site>();
  for (const { file, source } of sourceFiles()) {
    const shapes = [
      ...PREDICATES.map((p) => `if \\(!${p}\\(([^)]*)\\.permission\\)\\)`),
      ...DEFINITION_PREDICATES.map((p) => `if \\(!${p}\\([^,()]+,\\s*\\w+\\)\\)`),
    ];
    for (const shape of shapes) {
      const re = new RegExp(shape, "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(source)) !== null) {
        const block = source.slice(m.index, m.index + 700);
        const withKey = /throw new (\w+Error)\(\{\s*messageKey: "([^"]+)"/.exec(block);
        const anyThrow = /throw new (\w+Error)/.exec(block);
        const fn = enclosingFunction(source, m.index);
        const throws = withKey?.[1] ?? anyThrow?.[1] ?? "<no throw>";
        const messageKey = withKey?.[2] ?? "<no throw>";
        const key = `${file}:${fn} \u2192 ${messageKey}`;
        if (!found.has(key)) found.set(key, { file, fn, throws, messageKey, key });
      }
    }
  }
  return [...found.values()];
}

describe("a surface that hides its catalogue hides it everywhere (#998 \u00b7 #1004)", () => {
  const population = sites();

  it("finds a non-empty population \u2014 the derivation is not silently matching nothing", () => {
    // \u{1F534} A regex that stops matching answers "no offenders" in exactly the same
    // words as a clean tree. Wave 3 lost 78 test files to a glob that matched
    // nothing and exited 0.
    expect(population.length, "the scan found no permission-vs-definition sites").toBeGreaterThan(
      8,
    );
    // The surfaces the issues are about, by name \u2014 so a predicate rename that
    // halves the population fails here rather than passing quietly.
    for (const fn of ["createImport", "assertMayRun", "assertWritable", "assertMayExport"]) {
      expect
        .soft(
          population.some((s) => s.fn === fn),
          `${fn} is not in the population \u2014 the derivation has stopped seeing it`,
        )
        .toBe(true);
    }
    // And the two-decisions-in-one-function case, which the first version of
    // this file could not represent at all.
    expect(
      population.filter((s) => s.fn === "assertWritable").length,
      "assertWritable's second decision (the recipient's own permission) is invisible again",
    ).toBe(2);
  });

  it("every site is declared", () => {
    const undeclared = population.map((s) => s.key).filter((key) => !(key in DECLARED));

    expect(
      undeclared,
      "a new place that refuses a caller by comparing their grants against a definition's own " +
        "permission. Declare it in DECLARED: `hide` if the surface publishes a " +
        "permission-filtered catalogue (then it must throw NotFoundError with the same body an " +
        "unknown key gets), or `exempt` WITH the reason it is not a catalogue answer.\n" +
        undeclared.join("\n"),
    ).toEqual([]);
  });

  it("every `hide` site actually throws the catalogue's 404", () => {
    const hides = population.filter((s) => DECLARED[s.key]?.verdict === "hide");
    // Non-vacuity: if the filter above ever selects nothing, the assertion
    // under it passes while checking no code at all.
    expect(hides.length, "no site is declared `hide` \u2014 the check below is empty").toBe(7);

    const wrong = hides
      .filter((s) => s.throws !== "NotFoundError")
      .map((s) => `${s.key} throws ${s.throws}`);

    expect(
      wrong,
      "declared `hide` but refuses with something a caller can tell apart from an unknown key:\n" +
        wrong.join("\n"),
    ).toEqual([]);
  });

  it("no declaration is stale \u2014 every entry still names a real site", () => {
    // The other direction. A `hide` entry left behind after its site was
    // deleted is a claim this file can no longer support, and it would make the
    // check above pass by having less to check.
    const live = new Set(population.map((s) => s.key));
    const stale = Object.keys(DECLARED).filter((key) => !live.has(key));
    expect(stale, "declared here but no longer found in the tree:\n" + stale.join("\n")).toEqual(
      [],
    );
  });

  it("every delegate still delegates \u2014 the edges the derivation cannot see", () => {
    // \u{1F534} These call a declared site instead of asking the question themselves,
    // so nothing above would notice if one grew its own inline check. This is
    // the cheap half of that: the file must still contain the call.
    const missing: string[] = [];
    for (const entry of Object.keys(DELEGATES)) {
      const [file, fn] = entry.split(":") as [string, string];
      const source = readFileSync(join(process.cwd(), file), "utf8");
      if (!source.includes(`function ${fn}`)) missing.push(`${entry} \u2014 no such function`);
      else if (!source.includes("assertMayExport"))
        missing.push(`${entry} \u2014 no longer delegates`);
    }
    expect(missing, missing.join("\n")).toEqual([]);
  });

  it("every declaration carries a reason, and the exemptions are reasons rather than labels", () => {
    for (const [key, decl] of Object.entries(DECLARED)) {
      expect.soft(decl.why.length, `${key} has no reason`).toBeGreaterThan(40);
    }
    for (const [key, why] of Object.entries({ ...PUBLIC_VOCABULARY, ...DELEGATES })) {
      expect.soft(why.length, `${key} has no reason`).toBeGreaterThan(40);
    }
  });
});
