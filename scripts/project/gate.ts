import { GATE } from "../gate/definition.js";

/**
 * The gate of a project built as a fork (#1380, D80.6).
 *
 * `npm run gate` is the core's: it holds this repository to the first-party
 * composition, with route counts, generated documents and lists of the models,
 * capabilities and messages the core has. A fork that registers one module in
 * `src/projects/index.ts` moves every one of them, and may not edit the files
 * that hold them, so the core's gate cannot be green there and was never meant
 * to be. What a fork ran instead was a list written in a guide.
 *
 * This is that list, defined once, as the core's is (`scripts/gate/definition.ts`):
 *
 *     npm run project:gate -- --base <the core release the project is built on>
 *
 * It answers two questions: the project edited no file of the core's, and the
 * project's own code keeps the rules the core's code keeps.
 *
 * ## Nothing is left out in silence
 *
 * Every step of the core's gate has a decision here (`CORE_STEPS`): it runs as
 * it is, it runs in a project's form, or it is left out with the reason. Every
 * test file of the core's that a fork cannot pass is named (`LEFT_OUT_TESTS`),
 * with what it pins. `test/unit/project-gate.test.ts` fails when a core step
 * has no decision, and when an entry names a step or a file that is gone: an
 * exclusion that excludes nothing is a guard somebody believes they have.
 *
 * What was measured, on a fork with one module, and how other platforms draw
 * the same line, is `docs/project-gate.md`.
 */

/**
 * The groups a fork's pipeline runs the gate in (M82 T82.7), one job each,
 * as the core's pipeline runs its own gate by group
 * (`scripts/gate/definition.ts`). A group is what its job needs, not a
 * subject: the steps that need a database are together, because those jobs
 * carry Postgres and Redis and the others do not. Every step is in exactly
 * one, and `ci/project.gitlab-ci.yml` runs every group
 * (`test/unit/release/project-ci-template.test.ts`).
 */
export const PROJECT_GROUPS = {
  check:
    "the one rule, alone and first: seconds, and nothing after it is worth a runner's time when it fails",
  static:
    "the steps that read the tree, and the one that boots the app to render the document (it opens Redis, never Postgres)",
  database: "the migrations, applied to an empty database: the job carries Postgres and Redis",
  suite: "the suite, with Postgres and Redis",
  contract: "the typed client, which the pipeline keeps as an artifact for a front end",
} as const;

export type ProjectGroup = keyof typeof PROJECT_GROUPS;

export interface ProjectStep {
  /** The npm script, which is also the id used in messages. */
  readonly id: string;
  /** The pipeline job that runs it (`PROJECT_GROUPS`). */
  readonly group: ProjectGroup;
  /** The command, given the core release the project is built on. */
  readonly command: (base: string) => string;
  readonly why: string;
}

/** Where the project's suite reads tests from: the core's guards, and the project's own. */
export const SUITE_FOLDERS = [
  "test/unit",
  "test/contract",
  "test/endpoint/_meta",
  "src/projects",
  "test/projects",
] as const;

/**
 * The paths of the core team's own working files (#1460): its agent commands,
 * its tooling, its milestone breakdowns, and its merge-request bodies. They are in the core's repository and the handbook calls them
 * "core team" (`docs/handbook/where-things-live.md`); a project's checkout may
 * not have them, and the handbook says a project need not.
 *
 * A folder ends in a slash. `test/unit/project-gate.test.ts` holds each
 * `team` entry of {@link LEFT_OUT_TESTS} to naming one of these.
 */
export const TEAM_PATHS = [
  ".claude/",
  ".mcp.json",
  "tools/",
  "docs/milestones/",
  "docs/mr/",
] as const;

export interface LeftOutTest {
  /** A test file of the core's, under one of `SUITE_FOLDERS`. */
  readonly file: string;
  /**
   * `pin`: it states what the first-party composition is, and a fork changes
   * that by existing. `guard`: its rule is general and a project should be held
   * to it, but it reads the first-party units, or keeps its exceptions in a
   * core file; it is left out until it can see a project. None is today: the
   * eight that were (#1380) read every registered unit, and the two with a
   * list take a project's entries from `test/projects/guard-entries.ts`.
   * `team`: it reads the core team's own working files ({@link TEAM_PATHS}),
   * which a project's checkout does not have, so it fails there for what the
   * checkout lacks and not for anything the project did (#1460). It is green
   * in the core, and in a fork that still carries the files, which is why the
   * proof holds it to a different test than the other two.
   */
  readonly kind: "pin" | "guard" | "team";
  /** A phrase of the file that says what it holds; the entry is stale without it. */
  readonly holds: string;
  readonly why: string;
}

/**
 * The core's test files that a fork with a module cannot pass, as measured
 * (`docs/project-gate.md`). Whole files: the suite leaves each out by name.
 */
export const LEFT_OUT_TESTS: readonly LeftOutTest[] = [
  {
    file: "test/contract/boot-cost.test.ts",
    kind: "pin",
    holds: "routes per prefix",
    why: "the number of routes under each prefix and in each unit, pinned for the first-party composition",
  },
  {
    file: "test/contract/capability-slots.test.ts",
    kind: "pin",
    holds: "the capabilities the core had",
    why: "the exact tuple of capabilities, and each system role's grants: a project's capability is one more",
  },
  {
    file: "test/contract/first-party-units.test.ts",
    kind: "pin",
    holds: "every first-party module",
    why: "the light halves compose what the manifests compose; the manifests' registry also holds the project's modules",
  },
  {
    file: "test/contract/i18n-slots.test.ts",
    kind: "pin",
    holds: "the first-party catalogues",
    why: "the list of catalogues by unit and locale: a project's catalogue is one more",
  },
  {
    file: "test/contract/registry-expect.test.ts",
    kind: "pin",
    holds: "holds the composed events",
    why: "the composed notification events, listed with the sample module's among them and no other's",
  },
  {
    file: "test/endpoint/_meta/bundle-map.test.ts",
    kind: "pin",
    holds: "assigns every endpoint to a bundle",
    why: "every endpoint belongs to one of the core's own work bundles; a project's endpoint is in none",
  },
  {
    file: "test/endpoint/_meta/perf-coverage.test.ts",
    kind: "pin",
    holds: "is measured, or says why not",
    why: "every endpoint a person waits on has a benchmark record in the core's files, or a reason there",
  },
  {
    file: "test/unit/building-a-project.test.ts",
    kind: "pin",
    holds: "no build knows it",
    why: "the core ships `src/projects/index.ts` empty, and says so; a project's is not",
  },
  {
    file: "test/unit/first-party-recipes.test.ts",
    kind: "pin",
    holds: "are the six",
    why: "the recipes the core ships, by name: a project's recipe is one more",
  },
  {
    file: "test/unit/module-manifests.test.ts",
    kind: "pin",
    holds: "owns every worker file's starter exactly once",
    why: "the count of workers and the list of schedulers the first-party manifests declare",
  },
  {
    file: "test/unit/module-selection.test.ts",
    kind: "pin",
    holds: "is every first-party module that is not opt-in when the variable is unset",
    why: "what `QUARKINO_MODULES` resolves to, written out as the first-party ids",
  },
  {
    file: "test/unit/operator-pages.test.ts",
    kind: "pin",
    holds: "name only first-party recipes",
    why: "the operator's pages list the core's recipes, and the test holds the two lists equal",
  },
  {
    file: "test/unit/report-definition-cost.test.ts",
    kind: "pin",
    holds: "registers the expected number of reports",
    why: "the number of reports the first-party composition registers: a project's report is one more",
  },
  {
    file: "test/unit/scripts-build-every-module.test.ts",
    kind: "pin",
    holds: "keeps openapi.json current",
    why: "it runs `gen:inventory:check`, which holds the core's committed API document",
  },
  {
    file: "test/contract/versions-adr.test.ts",
    kind: "team",
    holds: "docs/milestones/",
    why: "it holds the upgrade decision (D-005) to the M74 milestone breakdown, `docs/milestones/M74-release-engineering.md`, a core team file",
  },
  {
    file: "test/unit/gate-definition-team-docs.test.ts",
    kind: "team",
    holds: "starts spelling the commands out again",
    why: "it scans the team's instruction set (`.claude/`, `tools/project-mcp/knowledge`, `docs/milestones/lane-contract.md`) for a runnable copy of the gate's commands",
  },
  {
    file: "test/unit/handbook-team-paths.test.ts",
    kind: "team",
    holds: "has a row for every entry at the top of the tree",
    why: "it holds every path the handbook names to exist, and the map of the tree to have a row for every top-level entry, and the team's `.claude/`, `tools/`, `docs/milestones/` and `docs/mr/` are among both",
  },
];

/** The suite's command: the folders, less every file named above. */
export function suiteCommand(): string {
  const excludes = LEFT_OUT_TESTS.map((entry) => `--exclude ${entry.file}`).join(" ");
  // `--passWithNoTests` is not passed: a project gate that found no test is
  // not a pass, and the core's guards are always there to be found.
  return `npx vitest run ${SUITE_FOLDERS.join(" ")} ${excludes}`;
}

const same = (id: string, group: ProjectGroup): ProjectStep => {
  const step = GATE.find((candidate) => candidate.id === id);
  if (!step) throw new Error(`The project gate runs "${id}", which the core's gate does not have.`);
  return { id, group, command: () => `npm run ${id}`, why: step.why };
};

/**
 * A step's command with the words a caller hands its last step
 * (`npm run project:gate -- --group contract -- --out client`). `npm run x`
 * gives its script nothing after an option unless `--` comes first, so one is
 * added where the command has none.
 */
export function withArguments(command: string, words: readonly string[]): string {
  if (words.length === 0) return command;
  const separator = command.startsWith("npm run ") && !command.includes(" -- ") ? " --" : "";
  return `${command}${separator} ${words.join(" ")}`;
}

/**
 * Whether `project:gate` checks the modules of `projects/project.json` itself
 * before it runs `steps`. Not when `project:check` is among them: it checks
 * them after the one rule, and loading every module twice cost a fork's check
 * job 25 s on the CI runner (T82.7, measured on the trial's first pipeline).
 */
export function gateChecksModules(steps: readonly Pick<ProjectStep, "id">[]): boolean {
  return !steps.some((step) => step.id === "project:check");
}

/** The steps `npm run project:gate` runs, in order. */
export const PROJECT_GATE: readonly ProjectStep[] = [
  {
    id: "project:check",
    group: "check",
    command: (base) => `npm run project:check -- --base ${base}`,
    why: "the one rule of a fork (D80.6): it adds files and edits none of the core's. First, because every step below trusts the core's files to be the release's",
  },
  same("typecheck", "static"),
  same("lint", "static"),
  same("build", "static"),
  same("licences:check", "static"),
  {
    id: "deps:check",
    group: "static",
    command: () => "npm run deps:check -- --project",
    why: "a project's file imports of another module only its `public/` folder, and reads no other module's table. The project's form: the core's ratchet is a core file, and counts cycles the core already has",
  },
  same("format:check", "static"),
  same("gen:error-keys:check", "static"),
  {
    id: "project:openapi:check",
    group: "static",
    command: () => "npm run project:openapi:check",
    why: "the project's own API document (`docs/projects/openapi.json`, D82.3) is the instance's as `projects/project.json` composes it, and keeps the rules every committed document keeps: 3.1.0, valid, no `nullable`. What a merge request's `spec:diff` compares, and what a client is generated from",
  },
  {
    id: "project:client",
    group: "contract",
    command: () => "npm run project:client",
    why: "a typed client generates from the project's document and compiles under `strict` (D82.4): the proof that the document is one a front end can use. The pipeline keeps the client as an artifact (T82.7); `-- --out <dir>` writes it for a front end by hand",
  },
  {
    id: "db:check",
    group: "database",
    command: (base) => `npm run db:check -- --base ${base}`,
    why: "the project's migrations apply to an empty database, build what the schema says and keep the rules of docs/migrations.md; the core's, in the lock at the release, are unchanged",
  },
  {
    id: "test",
    group: "suite",
    command: suiteCommand,
    why: "the core's guards over every route, schema and registry, which see the project's modules, and the project's own tests. The core's endpoint and integration suites are not run: they test the core, which the first step shows unchanged",
  },
];

export type CoreStepDecision =
  /** Runs in the project gate exactly as the core's gate runs it. */
  | { readonly core: string; readonly as: "same" }
  /** Runs in a form of the project's; `PROJECT_GATE` has the command and the reason. */
  | { readonly core: string; readonly as: "project" }
  /** Not run, and why. */
  | { readonly core: string; readonly as: "left-out"; readonly why: string }
  /**
   * Run on a merge request by the project's pipeline (T82.7), in a form of
   * the project's: it needs the merge request's base, which a local run has
   * not.
   */
  | {
      readonly core: string;
      readonly as: "merge-request";
      readonly command: string;
      readonly why: string;
    };

/** What becomes of each step of the core's gate. One decision for each, and no other. */
export const CORE_STEPS: readonly CoreStepDecision[] = [
  { core: "typecheck", as: "same" },
  { core: "lint", as: "same" },
  { core: "build", as: "same" },
  { core: "licences:check", as: "same" },
  {
    core: "neutrality:check",
    as: "left-out",
    why: "it holds the core free of every client's name. A project is a client's, and carries its name by right",
  },
  { core: "deps:check", as: "project" },
  {
    core: "gen:admin-panel:check",
    as: "left-out",
    why: "the admin panel's index of the core's own operations in `docs/admin-panel/endpoints.md`, read from the core's committed document",
  },
  {
    core: "journeys:check",
    as: "left-out",
    why: "the user journeys in `docs/journeys/` tell the core's own operations, read from the core's committed document. A project's operations are not in it",
  },
  {
    core: "release:hygiene",
    as: "left-out",
    why: "upgrade notes, breaking markers and extension points are the core's own releases'; `project:check` holds the project to the release it is built on",
  },
  { core: "format:check", as: "same" },
  {
    core: "gen:inventory:check",
    as: "left-out",
    why: "the endpoint inventory and the committed API document are the core's files, generated from every registered route; a fork cannot regenerate them. The project's own document is `project:openapi:check`'s",
  },
  {
    core: "gen:bundles:check",
    as: "left-out",
    why: "the map of the core's own work bundles, derived from the inventory above",
  },
  {
    core: "gen:collection:check",
    as: "left-out",
    why: "the API collection, read from the committed document above. It passes in a fork and says nothing of the project's routes",
  },
  {
    core: "gen:modules:check",
    as: "left-out",
    why: "the module table in `docs/modules.md`, a core document that lists every registered module",
  },
  {
    core: "gen:extension-points:check",
    as: "left-out",
    why: "the catalogue in `docs/extension-points.md`, a core document that lists every contribution. Its one general rule, that a slot's `contractTest` names the slot, is held for a project by `test/contract/extension-point-catalogue.test.ts`, which the suite runs",
  },
  {
    core: "gen:realtime:check",
    as: "left-out",
    why: "the page of stream kinds in `docs/realtime-kinds.md`, a core document composed from the first-party units' manifests. It lists no project kind, and a project's kinds are refused at boot like any other contribution",
  },
  {
    core: "gen:data-contract:check",
    as: "left-out",
    why: "`docs/data-contract.md` is read from the kernel's schema, which the first step shows unchanged",
  },
  { core: "gen:error-keys:check", as: "same" },
  {
    core: "gen:client:check",
    as: "left-out",
    why: "it generates a client from the core's committed document, which says nothing of the project's routes. The project's own is `project:client`, from `docs/projects/openapi.json`",
  },
  {
    core: "spec:release",
    as: "left-out",
    why: "it compares the core's document with the core's last release tag; a project's document is compared with its own merge base by `spec:diff`",
  },
  {
    core: "spec:diff",
    as: "merge-request",
    command:
      "npm run spec:diff -- --file docs/projects/openapi.json --base $CI_MERGE_REQUEST_DIFF_BASE_SHA",
    why: "run on the project's document, not the core's: a merge request that breaks what the project's clients call fails unless labelled `breaking-change` (or `gate-override::spec-diff`, a tool's defect), as in the core. Not in a local run: it compares with the merge request's base",
  },
  { core: "db:check", as: "project" },
  { core: "test", as: "project" },
];
