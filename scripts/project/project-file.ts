import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";

/**
 * `projects/project.json`: what a project built as a fork of the core is, in
 * one versioned file (M82 T82.2, D82.2).
 *
 * ```json
 * { "name": "trial", "core": "v2.0.0", "modules": ["wallet", "lookups"], "dependencies": {} }
 * ```
 *
 * - `core` is the release the project is built on. `project:check` and
 *   `project:gate` compare with it when no `--base` is given (`--base` still
 *   wins), and refuse when it is not in the branch's history: a rebase that
 *   did not move it, or a typo, fails loudly instead of comparing with the
 *   wrong release.
 * - `modules` is what the project's instance runs, checked with the
 *   composition's own resolver, so a module that is not registered, or a
 *   dependency left out, is reported as the boot reports it.
 * - `foreignKeys` declares a foreign key from a table of the project's to a
 *   kernel column the data contract publishes. Prisma wants a back-relation on
 *   the kernel's model for a relation, which a project cannot add (#1455), so
 *   the project writes the constraint in its migration and says so here:
 *   `db:check` explains the drift the key causes, and verifies it
 *   (`scripts/db-check/declared-keys.ts`).
 * - `name` is the slug of the project's build version (T82.6); `dependencies`
 *   its own npm packages (T82.5).
 *
 * The shape is `project-file.schema.json`, beside this file, which an editor
 * can be pointed at. The core has no such file, and nothing in the core's gate
 * reads one: `projects/` is a project's folder (`core-untouched.ts`).
 *
 * Before this, every project command took `--base <tag>`, and the guide wrote
 * the tag four times, two of them a release that does not exist. Backstage
 * keeps an adopter's upstream version in a file for the same reason
 * (`backstage.json`, "Keeping Backstage Updated", read 2026-10-14).
 */

export const PROJECT_FILE = "projects/project.json";
const SCHEMA_FILE = join(import.meta.dirname, "project-file.schema.json");

export interface ProjectFile {
  readonly name: string;
  /** A release tag (`v2.0.0`, `v2.0.0-rc.1`), or the full commit a fork was cut from. */
  readonly core: string;
  /** Absent: every registered module that is not opt-in. */
  readonly modules?: readonly string[];
  /** Package name → exact version. */
  readonly dependencies: Readonly<Record<string, string>>;
  /** Absent in the file: none. */
  readonly foreignKeys: readonly ProjectForeignKey[];
}

/** The actions a declared key may take on delete. */
export const ON_DELETE_ACTIONS = ["CASCADE", "SET NULL", "RESTRICT", "NO ACTION"] as const;
export type OnDeleteAction = (typeof ON_DELETE_ACTIONS)[number];

/** A foreign key a project declares: `from` and `to` are `<table>.<column>`. */
export interface ProjectForeignKey {
  readonly from: string;
  readonly to: string;
  readonly onDelete: OnDeleteAction;
}

/** A refusal to stand on: the command prints `message` and exits with `exitCode`. */
export class ProjectFileError extends Error {
  constructor(
    message: string,
    readonly exitCode = 2,
  ) {
    super(message);
    this.name = "ProjectFileError";
  }
}

let compiled: ReturnType<Ajv2020["compile"]> | undefined;
function validator() {
  compiled ??= new Ajv2020({ allErrors: true, strict: true }).compile(
    JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as object,
  );
  return compiled;
}

/** One line per schema error, each at the field's path. */
function describe(error: ErrorObject): string {
  const at = error.instancePath === "" ? "" : error.instancePath;
  if (error.keyword === "additionalProperties") {
    const key = (error.params as { additionalProperty: string }).additionalProperty;
    return `${at}/${key}: not a field of ${PROJECT_FILE}`;
  }
  if (error.keyword === "required") {
    return `${at}/${(error.params as { missingProperty: string }).missingProperty}: required`;
  }
  if (error.keyword === "propertyNames") {
    return `${at}/${(error.params as { propertyName: string }).propertyName}: not a package name`;
  }
  if (error.keyword === "enum" && at.endsWith("/onDelete")) {
    return `${at}: must be one of ${ON_DELETE_ACTIONS.join(", ")}`;
  }
  if (error.keyword === "pattern" && /\/foreignKeys\/\d+\/(?:from|to)$/.test(at)) {
    return `${at}: must be <table>.<column>, lower-case with underscores`;
  }
  return `${at || "/"}: ${error.message ?? error.keyword}`;
}

/** Why `value` is not a project file, field by field; empty when it is one. */
export function projectFileProblems(value: unknown): string[] {
  const validate = validator();
  const problems = (validate(value) ? [] : (validate.errors ?? []))
    // `propertyNames` reports twice: the name, then the pattern it failed.
    .filter((error) => !error.propertyName)
    .map(describe);
  return [...new Set([...problems, ...foreignKeyProblems(value)])];
}

/**
 * What the schema cannot say about `foreignKeys`: a column holds one key, so
 * its constraint name (`<table>_<column>_fkey`, Prisma's) is unique.
 */
function foreignKeyProblems(value: unknown): string[] {
  const keys = (value as { foreignKeys?: unknown } | null)?.foreignKeys;
  if (!Array.isArray(keys)) return [];
  const seen = new Map<string, number>();
  const problems: string[] = [];
  keys.forEach((key: unknown, index) => {
    const from = (key as { from?: unknown } | null)?.from;
    if (typeof from !== "string" || !/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(from)) return;
    const first = seen.get(from);
    if (first === undefined) seen.set(from, index);
    else
      problems.push(
        `/foreignKeys/${index}/from: ${from} already has a key, at /foreignKeys/${first}`,
      );
  });
  return problems;
}

/** The file's content, checked; throws a {@link ProjectFileError} naming each field that is wrong. */
export function parseProjectFile(text: string, path = PROJECT_FILE): ProjectFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new ProjectFileError(`${path} is not JSON: ${(error as Error).message}`);
  }
  const problems = projectFileProblems(value);
  if (problems.length > 0) {
    throw new ProjectFileError(`${path} is not a project file:\n  ${problems.join("\n  ")}`);
  }
  const file = value as Omit<ProjectFile, "dependencies" | "foreignKeys"> & {
    dependencies?: Record<string, string>;
    foreignKeys?: ProjectForeignKey[];
  };
  return {
    name: file.name,
    core: file.core,
    ...(file.modules ? { modules: file.modules } : {}),
    dependencies: file.dependencies ?? {},
    foreignKeys: file.foreignKeys ?? [],
  };
}

/** The project file under `root`, or null when there is none (the core's own checkout). */
export function readProjectFile(root: string = process.cwd()): ProjectFile | null {
  const path = join(root, PROJECT_FILE);
  if (!existsSync(path)) return null;
  return parseProjectFile(readFileSync(path, "utf8"));
}

/**
 * Why `modules` is not a list this core can run, in the boot's own words
 * (`resolveModuleSelection`, which `QUARKINO_MODULES` goes through), or null.
 * Loaded when asked: the module definitions are the whole application's tree,
 * and the file's other checks need none of it.
 */
export async function modulesProblem(modules: readonly string[]): Promise<string | null> {
  const { resolveModuleSelection } = await import("../../src/modules/selection.js");
  try {
    resolveModuleSelection(modules.join(","));
    return null;
  } catch (error) {
    return `${PROJECT_FILE} /modules: ${(error as Error).message}`;
  }
}

function git(root: string, args: readonly string[]): { status: number; stdout: string } {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return { status: result.status ?? 1, stdout: (result.stdout ?? "").trim() };
}

/**
 * Refuse a `core` that is not in the branch's history, naming the fix. A tag
 * this clone does not have is told apart from one that is not an ancestor: a
 * shallow CI clone has no tags, and "not an ancestor" would send its reader
 * looking for a rebase that did not happen. In a project's pipeline the tag
 * comes from the project's own repository, so the message names that fix too
 * (the fork trial's pipeline met it on its first core update).
 */
export function assertCoreInHistory(core: string, root: string = process.cwd()): void {
  const known = git(root, ["rev-parse", "--verify", "--quiet", `${core}^{commit}`]);
  if (known.status !== 0) {
    throw new ProjectFileError(
      `${PROJECT_FILE} names core ${core}, which this clone does not have. Fetch it ` +
        `(git fetch core tag ${core}, or git fetch --tags), then run this again. In the ` +
        "project's pipeline, the clone fetches the tag from the project's own repository: " +
        `push it there once (git push -o ci.skip origin ${core}).`,
    );
  }
  if (git(root, ["merge-base", "--is-ancestor", core, "HEAD"]).status !== 0) {
    throw new ProjectFileError(
      `${PROJECT_FILE} names core ${core}, which is not an ancestor of HEAD. If you rebased ` +
        "onto another core release, move `core` to the release you rebased onto, in the same " +
        "commit.",
    );
  }
}

/** The base a project command compares with, and where it came from. */
export interface ResolvedBase {
  readonly base: string;
  readonly from: "flag" | "file";
  /** The project file, or null in a checkout that has none. */
  readonly file: ProjectFile | null;
  /** A line to print before the command's own output, when there is something to say. */
  readonly note?: string;
}

/**
 * `--base` when given, else `core` from the project file, checked against the
 * branch's history. With neither, a refusal that says both ways to give one.
 */
export function resolveBase(
  flag: string | undefined,
  command: string,
  root: string = process.cwd(),
): ResolvedBase {
  const file = readProjectFile(root);
  if (flag !== undefined) {
    return {
      base: flag,
      from: "flag",
      file,
      ...(file && file.core !== flag
        ? { note: `--base ${flag} given: it wins over ${PROJECT_FILE}, which names ${file.core}.` }
        : {}),
    };
  }
  if (file === null) {
    throw new ProjectFileError(
      `${command} needs the core release the project is built on: --base <tag>\n` +
        `  Or write it once, as "core", in ${PROJECT_FILE}.`,
    );
  }
  assertCoreInHistory(file.core, root);
  return { base: file.core, from: "file", file, note: `Base ${file.core}, from ${PROJECT_FILE}.` };
}
