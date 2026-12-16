/**
 * Run the gate from its definition (#698).
 *
 * ```
 * npm run gate                     # every local step, in order
 * npm run gate -- --group static   # one group (what CI invokes)
 * npm run gate -- --list           # print the definition and run nothing
 * ```
 *
 * The point is not convenience. It is that `.gitlab-ci.yml` and a person at a
 * terminal read the SAME list, so a command cannot reach one and not the other
 * — which is exactly how `gen:index:check` and `spec:diff` came to run in CI
 * and in no document anybody had.
 *
 * The summary names the step that failed. A gate whose failure has to be found
 * by scrolling a log is one people learn to run less often.
 */
import { spawnSync } from "node:child_process";
import { assertSupportedNode } from "../node-version.js";
import { CI_GATE, GATE, LOCAL_GATE, type GateStep } from "./definition.js";
import { formatAttribution, readAttribution } from "./attribution-report.js";

// Before anything, including `--list` (#754). A gate run on the wrong Node
// major does not fail as a version error; it fails as five tests in three
// files that have nothing to do with the change under test.
assertSupportedNode();

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : (argv[at + 1] ?? "");
};
const has = (name: string) => argv.includes(`--${name}`);

/** Everything after a bare `--`, handed to the last step of the group. */
const passthrough = argv.includes("--") ? argv.slice(argv.indexOf("--") + 1) : [];

function describe(step: GateStep, ci: boolean): string {
  const where = ci ? (step.ci ?? "(not run in CI)") : (step.local ?? "(local only: not run)");
  const scope = step.ciNodeOneOnly ? " · CI: first shard only" : "";
  return `${step.id.padEnd(22)} ${where}${scope}`;
}

if (has("list")) {
  const ci = has("ci");
  console.log(
    `The gate — ${GATE.length} commands, ${ci ? "as CI runs them" : "as a person runs them"}\n`,
  );
  for (const step of GATE) {
    console.log(`  ${describe(step, ci)}`);
    if (step.ciCondition) console.log(`  ${" ".repeat(22)} only when ${step.ciCondition}`);
    if (step.chained) console.log(`  ${" ".repeat(22)} chained — stops the group on failure`);
  }
  process.exit(0);
}

const ci = has("ci") || process.env.CI === "true";
const group = flag("group");
const selected = (ci ? CI_GATE : LOCAL_GATE).filter(
  (step) => group === undefined || step.group === group,
);

if (selected.length === 0) {
  console.error(`No gate steps match --group ${group ?? "(none)"}.`);
  process.exit(2);
}

const failures: string[] = [];
for (const [index, step] of selected.entries()) {
  const base = (ci ? step.ci : step.local)!;
  const last = index === selected.length - 1;
  const command = last && passthrough.length > 0 ? `${base} ${passthrough.join(" ")}` : base;
  console.log(`\n▶ ${step.id} — ${command}`);
  const result = spawnSync(command, { shell: true, stdio: "inherit" });
  const code = result.status ?? 1;
  console.log(`${code === 0 ? "✓" : "✗"} ${step.id} → exit ${code}`);
  if (code !== 0) {
    failures.push(step.id);
    // A chained step's successors read what it writes, so carrying on would
    // measure yesterday's tree and call it a pass.
    if (step.chained) {
      console.error(
        `\n${step.id} is chained — stopping, because the next step reads what it writes.`,
      );
      break;
    }
  }
}

if (failures.length > 0) {
  console.error(`\nThe gate failed at: ${failures.join(", ")}`);
  // #761 AC 3 — "the gate reports which worker ran a failing file". The log was
  // already written per file; nothing pointed at it, which is the same as not
  // having it. Printed only when the SUITE fails, because a summary on every
  // green run is a summary people learn to scroll past.
  if (failures.includes("test")) {
    console.error(formatAttribution(readAttribution()));
  }
  process.exit(1);
}
console.log(
  `\nThe gate passed — ${selected.length} of ${GATE.length} commands${group ? ` (group: ${group})` : ""}.`,
);
