import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { CI_GATE, GATE, LOCAL_GATE } from "../../scripts/gate/definition.js";

/**
 * The gate is defined in one place, and this is what keeps it there (#698).
 *
 * ## What went wrong, and why moving the list would not have fixed it
 *
 * The documented gate said six commands. CI ran eight. Two, `spec:diff` among
 * them, had reached the CI file and no document anybody read, and that was discovered by a pipeline going red — which is not a discovery, it is
 * the absence of one until the cost is paid.
 *
 * Writing the list into `scripts/gate/definition.ts` and pointing CI at it fixes
 * today's disagreement and nothing else: the next command added straight to the
 * YAML puts the two back out of step, exactly as before, and the definition then
 * reads as authoritative while being wrong. The duplication would have been
 * MOVED, not removed.
 *
 * So the drift is asserted in both directions, because it can happen in both:
 *
 *  - a command reaches `.github/workflows/ci.yml` and not the definition (how the two
 *    strays got in), and
 *  - a command leaves the definition while its npm script is still there to be
 *    run (how a step gets quietly dropped from the gate).
 *
 * Neither is visible in a diff of the other file. That is the whole point.
 */

const CI_YAML = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const PACKAGE = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { scripts: Record<string, string> };

/**
 * The commands of the jobs a change cannot land without: `checks` on the pull
 * request, and `shard` in the merge queue, which the required `gate` stands
 * for. `tests` is left out: it is not required, so a group only it runs would
 * be a group nothing holds.
 */
const REQUIRED_JOBS = ["checks", "shard"];

function commandsOf(yaml: string, jobs: readonly string[] = REQUIRED_JOBS): string {
  const workflow = parse(yaml) as { jobs: Record<string, { steps: { run?: string }[] }> };
  return jobs
    .flatMap((name) => {
      const job = workflow.jobs[name];
      if (!job) throw new Error(`ci.yml has no job \`${name}\`: it runs the gate; was it renamed?`);
      return job.steps.map((step) => step.run ?? "");
    })
    .join("\n");
}

/**
 * Every npm script the block invokes. `npm ci` is an install, not a gate step,
 * and does not match either form.
 */
function npmScriptsIn(block: string): string[] {
  const found = new Set<string>();
  for (const [, name] of block.matchAll(/\bnpm run ([a-z0-9:_-]+)/g)) found.add(name!);
  for (const _ of block.matchAll(/\bnpm test\b/g)) found.add("test");
  return [...found].sort();
}

/** The groups CI asks the runner for. */
function groupsInvokedIn(block: string): string[] {
  return [
    ...new Set(
      [...block.matchAll(/scripts\/gate\/run\.ts[^\n]*--group ([a-z]+)/g)].map((m) => m[1]!),
    ),
  ].sort();
}

/**
 * A package script that is part of the gate by its shape: anything that checks
 * a generated artefact is current, plus the named steps. `audit:bounds`
 * and `perf:bench` are deliberately NOT here — they are tools somebody runs,
 * not commands a change must pass.
 */
const NAMED_GATE_SCRIPTS = [
  "typecheck",
  "lint",
  "build",
  "test",
  "spec:diff",
  "spec:release",
  "release:hygiene",
];

/**
 * A `*:check` that is an operator's tool, not a gate step, each with why. The
 * shape rule is narrowed here and nowhere else, so an exemption is read.
 */
const OPERATOR_CHECKS: Readonly<Record<string, string>> = {
  // M72 T72.6: it checks the operator's own `QUARKINO_LOCALES_DIR`. The
  // repository has none to give it; the fixture is partial on purpose.
  "locales:check": "an operator's locales directory, before a deploy",
  // M80 T80.14: it compares a FORK with the core release it is built on, and
  // needs that release as `--base`. In the core itself every change is a
  // change to a core file, so it has nothing to pass here.
  "project:check": "a project's fork, against the core release it is built on",
  // M82 T82.3: a project's own API document, a step of the project gate. The
  // core has no project file, and the command refuses there.
  "project:openapi:check": "a project's own API document, in its fork",
};

function gateRelevantScripts(): string[] {
  return Object.keys(PACKAGE.scripts)
    .filter((name) => name.endsWith(":check") || NAMED_GATE_SCRIPTS.includes(name))
    .filter((name) => !(name in OPERATOR_CHECKS))
    .sort();
}

describe("the gate is defined once (#698)", () => {
  it("finds the commands it is meant to police — the scanner, before the verdicts", () => {
    // A scan that silently matched nothing would make every assertion below
    // pass by measuring an empty corpus. So the scanner is shown working on a
    // block that does contain a stray, and on the real file.
    expect(npmScriptsIn("  - npm ci\n  - npm run audit:bounds\n  - npm test\n")).toEqual([
      "audit:bounds",
      "test",
    ]);
    expect(groupsInvokedIn("npx tsx scripts/gate/run.ts --ci --group static\n")).toEqual([
      "static",
    ]);

    const block = commandsOf(CI_YAML);
    expect(
      groupsInvokedIn(block).length,
      "CI no longer invokes the gate runner at all",
    ).toBeGreaterThan(0);
    // Non-emptiness only. Whether the two lists AGREE is the next two tests'
    // verdict, and a corpus check that also drew it would leave a failure here
    // ambiguous between "the scanner has broken" and "somebody dropped a step".
    expect(gateRelevantScripts().length).toBeGreaterThan(0);
    expect(npmScriptsIn(block).length + groupsInvokedIn(block).length).toBeGreaterThan(0);
  });

  it("🔒 fails when a command is added to ci.yml and not to the definition", () => {
    const declared = new Set(GATE.map((step) => step.id));
    const stray = npmScriptsIn(commandsOf(CI_YAML, ["checks", "tests", "shard"])).filter(
      (name) => !declared.has(name),
    );

    expect(
      stray,
      "these commands run in CI and are in no document: add them to `scripts/gate/definition.ts` " +
        "with where and why they run, or take them out of `.github/workflows/ci.yml`. A gate written in two " +
        "places is two gates, and only one of them is read — which is how `spec:diff` " +
        "came to run in CI and appear in nobody's list (#698)",
    ).toEqual([]);
  });

  it("🔒 fails when a command leaves the definition while its npm script is still there", () => {
    const declared = new Set(GATE.map((step) => step.id));
    const undeclared = gateRelevantScripts().filter((name) => !declared.has(name));

    expect(
      undeclared,
      "package.json defines these and the gate definition does not mention them. Either they are " +
        "gate steps — declare them — or they are not, and the rule that made them look like one " +
        "(`*:check`, or the named five) needs narrowing here, in the open",
    ).toEqual([]);
  });

  it("🔒 runs every CI step: no step can be declared for CI and reached by nothing", () => {
    const invoked = new Set(groupsInvokedIn(commandsOf(CI_YAML)));
    const unreachable = CI_GATE.filter((step) => !invoked.has(step.group)).map((step) => step.id);

    expect(
      unreachable,
      "these steps carry a CI command and their group is invoked in no required job of `ci.yml`, so " +
        "the definition claims a coverage CI does not have. A step that is declared and not run is " +
        "worse than one that is missing: it reads as covered",
    ).toEqual([]);

    // And the reverse: a group CI asks for that the definition cannot fill
    // would exit 2 at runtime, in a pipeline, fifteen minutes late.
    const groups = new Set<string>(CI_GATE.map((step) => step.group));
    expect([...invoked].filter((group) => !groups.has(group))).toEqual([]);
  });

  it("carries both forms where they differ, rather than pretending one is the other", () => {
    // `format:check` local-only and `test` sharded in CI are the two places the
    // gate genuinely differs by where it runs. Flattening either would be a
    // regression that looks like a simplification, so both are pinned.
    expect(LOCAL_GATE.map((s) => s.id)).toContain("format:check");
    expect(CI_GATE.map((s) => s.id)).not.toContain("format:check");
    expect(GATE.find((s) => s.id === "test")?.ci).toContain("--shard=");

    // Every step says where and why. A definition of record with a blank
    // justification is the document that was missing in the first place.
    for (const step of GATE) {
      expect(step.local ?? step.ci, `${step.id} runs nowhere`).toBeTruthy();
      expect(step.why.length, `${step.id} has no stated reason`).toBeGreaterThan(20);
    }
  });
});
