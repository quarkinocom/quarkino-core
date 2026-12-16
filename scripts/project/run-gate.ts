/**
 * Run the gate of a project built as a fork (#1380).
 *
 * ```
 * npm run project:gate                             # every step, in order
 * npm run project:gate -- --step lint               # one step
 * npm run project:gate -- --group static            # one group (what a fork's pipeline runs)
 * npm run project:gate -- --group contract -- --out client   # arguments for the group's last step
 * npm run project:gate -- --base v2.0.0             # against another release than the file's
 * npm run project:gate -- --list                    # what runs, what is left out and why
 * ```
 *
 * The base is the core release the project is built on: what `project:check`
 * compares the branch with, and what `db:check` holds the migration lock to.
 * It is `core` in `projects/project.json` (M82 T82.2), checked to be in the
 * branch's history; `--base` wins over it.
 *
 * A group is one job of a fork's pipeline (`PROJECT_GROUPS`, T82.7), as
 * `npm run gate -- --group` is one job of the core's. What follows a bare
 * `--` goes to the group's last step, as there.
 *
 * The summary names the step that failed, and a run that passes says how many
 * of the core's steps it did not run, so a green here is never read as the
 * core's gate.
 */
import { spawnSync } from "node:child_process";
import { assertSupportedNode } from "../node-version.js";
import {
  CORE_STEPS,
  gateChecksModules,
  LEFT_OUT_TESTS,
  PROJECT_GATE,
  PROJECT_GROUPS,
  withArguments,
} from "./gate.js";
import { modulesProblem, ProjectFileError, resolveBase } from "./project-file.js";

assertSupportedNode();

const all = process.argv.slice(2);
const dashes = all.indexOf("--");
const argv = dashes === -1 ? all : all.slice(0, dashes);
/** Everything after a bare `--`, handed to the last step selected. */
const passthrough = dashes === -1 ? [] : all.slice(dashes + 1);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  const value = at === -1 ? undefined : argv[at + 1];
  return value && !value.startsWith("--") ? value : undefined;
};

const leftOut = CORE_STEPS.filter((step) => step.as === "left-out");
const onMergeRequest = CORE_STEPS.filter((step) => step.as === "merge-request");

if (argv.includes("--list")) {
  console.log(`The project gate — ${PROJECT_GATE.length} commands, by group (a fork's CI job)\n`);
  for (const step of PROJECT_GATE) {
    console.log(`  ${step.id.padEnd(22)} ${step.group.padEnd(9)} ${step.command("<base>")}`);
  }
  console.log(`\nSteps of the core's gate run on a merge request — ${onMergeRequest.length}\n`);
  for (const step of onMergeRequest) {
    if (step.as === "merge-request") {
      console.log(`  ${step.core.padEnd(28)} ${step.command}\n${" ".repeat(31)}${step.why}`);
    }
  }
  console.log(`\nSteps of the core's gate it does not run — ${leftOut.length}\n`);
  for (const step of leftOut) {
    if (step.as === "left-out") console.log(`  ${step.core.padEnd(28)} ${step.why}`);
  }
  console.log(`\nTest files of the core's it does not run — ${LEFT_OUT_TESTS.length}\n`);
  for (const entry of LEFT_OUT_TESTS) {
    console.log(`  ${entry.file}  [${entry.kind}]\n      ${entry.why}`);
  }
  process.exit(0);
}

const group = flag("group");
if (argv.includes("--group") && !(group !== undefined && Object.hasOwn(PROJECT_GROUPS, group))) {
  console.error(
    `No group of the project gate is called "${group ?? ""}". It has: ` +
      `${Object.keys(PROJECT_GROUPS).join(", ")}.`,
  );
  process.exit(2);
}
// A passthrough reaches a shell: words a shell reads as one word each, and nothing more.
if (passthrough.some((word) => !/^[A-Za-z0-9._/=:@+-]+$/.test(word))) {
  console.error(
    `project:gate: the arguments after -- must be plain words: ${passthrough.join(" ")}`,
  );
  process.exit(2);
}

const given = flag("base");
// A ref, and nothing a shell would read as more than one word.
if (argv.includes("--base") && (!given || !/^[A-Za-z0-9._/~^-]+$/.test(given))) {
  console.error(
    "project:gate needs the core release the project is built on: --base <tag>\n" +
      "  npm run project:gate -- --list   prints what it runs and what it leaves out.",
  );
  process.exit(2);
}
const only = flag("step");
const selected = PROJECT_GATE.filter(
  (step) =>
    (only === undefined || step.id === only) && (group === undefined || step.group === group),
);
if (selected.length === 0) {
  console.error(
    `No step of the project gate is called "${only}"${group ? ` in the group ${group}` : ""}. ` +
      `It has: ${PROJECT_GATE.map((step) => step.id).join(", ")}.`,
  );
  process.exit(2);
}

let base: string;
try {
  const resolved = resolveBase(given, "project:gate");
  const modules = gateChecksModules(selected) ? resolved.file?.modules : undefined;
  const problem = modules ? await modulesProblem(modules) : null;
  if (problem) throw new ProjectFileError(problem);
  if (resolved.note) console.log(resolved.note);
  base = resolved.base;
} catch (error) {
  if (!(error instanceof ProjectFileError)) throw error;
  console.error(
    `${error.message}\n  npm run project:gate -- --list   prints what it runs and what it leaves out.`,
  );
  process.exit(error.exitCode);
}

const failures: string[] = [];
for (const [index, step] of selected.entries()) {
  const last = index === selected.length - 1;
  const command = withArguments(step.command(base), last ? passthrough : []);
  console.log(`\n▶ ${step.id} — ${command}`);
  const result = spawnSync(command, { shell: true, stdio: "inherit" });
  const code = result.status ?? 1;
  console.log(`${code === 0 ? "✓" : "✗"} ${step.id} → exit ${code}`);
  if (code !== 0) failures.push(step.id);
}

if (failures.length > 0) {
  console.error(`\nThe project gate failed at: ${failures.join(", ")}`);
  process.exit(1);
}
console.log(
  `\nThe project gate passed — ${selected.length} of ${PROJECT_GATE.length} commands` +
    `${only ? ` (step: ${only})` : ""}${group ? ` (group: ${group})` : ""}. Not run, by declaration: ${leftOut.length} steps of the ` +
    `core's gate and ${LEFT_OUT_TESTS.length} of its test files (--list says which, and why).`,
);
