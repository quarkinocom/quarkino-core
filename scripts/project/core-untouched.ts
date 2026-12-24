import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { fileAt, packageProblems, type PackageJson } from "./deps.js";
import {
  modulesProblem,
  ProjectFileError,
  resolveBase,
  type ResolvedBase,
} from "./project-file.js";

/**
 * The one rule a project built as a fork keeps (D80.6): it adds files, and
 * edits none of the core's.
 *
 *   npm run project:check                  # the base is `core` in projects/project.json
 *   npm run project:check -- --base v2.0.0  # or given, which wins
 *
 * Compares the branch with the core release it is built on and fails, naming
 * each file, when a change falls outside what is the project's. While that
 * holds, taking the next core release is a rebase with nothing to resolve.
 * What a project needs and cannot do from its own files is a missing seam: ask
 * the core for it (the Extension request issue template) instead of editing.
 */

/** The schema folders that are the core's. Any other folder there is a project's. */
const CORE_SCHEMA_FOLDERS = new Set([
  "kernel",
  "content",
  "wallet",
  "payments",
  "commerce",
  "engagement",
  "chat_bots",
  "helpdesk",
]);

/** Folders that are the project's whole: anything under them may be added, changed or removed. */
export const PROJECT_FOLDERS = [
  "src/projects/",
  "test/projects/",
  "docs/projects/",
  "projects/",
] as const;

/**
 * Written by `npm run db:lock` when a migration is added, a project's
 * included. A rebase that conflicts here is resolved by taking the core's file
 * and running `npm run db:lock` again.
 */
export const SHARED_FILES: ReadonlySet<string> = new Set(["prisma/migrations/RELEASED.lock"]);

export interface Change {
  /** Git's status letter: A added, M modified, D deleted, R renamed, and so on. */
  status: string;
  path: string;
}

/** Why a change is not the project's to make, or `null` when it is. */
export function offence(change: Change): string | null {
  const { status, path } = change;
  if (PROJECT_FOLDERS.some((folder) => path.startsWith(folder))) return null;
  if (SHARED_FILES.has(path)) return null;

  const schema = /^prisma\/schema\/([^/]+)\//.exec(path);
  if (schema) {
    return CORE_SCHEMA_FOLDERS.has(schema[1]!)
      ? `${path}: a core module's schema. A project's tables go in a folder of its own.`
      : null;
  }
  if (path.startsWith("prisma/migrations/")) {
    return status === "A" ? null : `${path}: a released migration is never changed. Add a new one.`;
  }
  return `${path}: a core file. Add files under src/projects/ (or ask the core for the seam).`;
}

export function offences(changes: readonly Change[]): string[] {
  return changes.map(offence).filter((reason): reason is string => reason !== null);
}

/**
 * The two files `npm run project:deps` writes (M82 T82.5, D82.7). A change to
 * them is not refused by path but read by key: `package.json` may be the base
 * release's plus exactly the dependencies `projects/project.json` declares,
 * and the lockfile may change only beside it. Any lockfile `npm ci` accepts
 * with that `package.json` is accepted: npm re-resolves entries it did not
 * need to, and a byte comparison would refuse every install.
 */
export const DEPENDENCY_FILES = new Set(["package.json", "package-lock.json"]);

export interface DependencyCheck {
  readonly base: PackageJson;
  readonly head: PackageJson;
  readonly declared: Readonly<Record<string, string>>;
}

/**
 * Every reason the changes are not the project's to make. `dependencies` is
 * asked for only when `package.json` changed, since it reads two commits.
 */
export function changeOffences(
  changes: readonly Change[],
  dependencies: () => DependencyCheck,
): string[] {
  const found = offences(changes.filter((change) => !DEPENDENCY_FILES.has(change.path)));
  const manifest = changes.find((change) => change.path === "package.json");
  const lock = changes.find((change) => change.path === "package-lock.json");
  if (manifest?.status === "D" || lock?.status === "D") {
    found.push(
      `${manifest?.status === "D" ? "package.json" : "package-lock.json"}: removed. It is the ` +
        "core's file, and a project only adds its declared dependencies to it.",
    );
  } else if (manifest) {
    const { base, head, declared } = dependencies();
    found.push(...packageProblems(base, head, declared));
  } else if (lock) {
    found.push(
      "package-lock.json: changed, and package.json is not. Take the core's file and run " +
        "npm run project:deps, which writes both from the release and the declaration.",
    );
  }
  return found;
}

/** `git diff --name-status` output, a rename read as its new path. */
export function parseNameStatus(output: string): Change[] {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status = "", ...paths] = line.split("\t");
      return { status: status[0] ?? "", path: paths.at(-1) ?? "" };
    });
}

async function main(argv: readonly string[]): Promise<void> {
  const at = argv.indexOf("--base");
  let resolved: ResolvedBase;
  try {
    resolved = resolveBase(at >= 0 ? argv[at + 1] : undefined, "project:check");
  } catch (error) {
    if (!(error instanceof ProjectFileError)) throw error;
    console.error(error.message);
    process.exit(error.exitCode);
  }
  if (resolved.note) console.log(resolved.note);
  const diff = execFileSync("git", ["diff", "--name-status", `${resolved.base}...HEAD`], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const changes = parseNameStatus(diff);
  const found = changeOffences(changes, () => ({
    base: JSON.parse(fileAt(resolved.base, "package.json")) as PackageJson,
    head: JSON.parse(fileAt("HEAD", "package.json")) as PackageJson,
    declared: resolved.file?.dependencies ?? {},
  }));
  if (found.length > 0) {
    console.error(`project:check: ${found.length} change(s) outside the project's own files:\n`);
    for (const reason of found) console.error(`  ${reason}`);
    process.exit(1);
  }
  // The modules the file names, checked by the boot's own resolver, after the
  // one rule: loading every module costs tens of seconds on a CI runner, and
  // a change to a core file is answered without it (T82.7 AC4, measured on
  // the trial's first pipeline: 25 s of a 160 s check job).
  const modules = resolved.file?.modules;
  const problem = modules ? await modulesProblem(modules) : null;
  if (problem) {
    console.error(problem);
    process.exit(new ProjectFileError(problem).exitCode);
  }
  console.log(`project:check passed: ${changes.length} changed file(s), none of them the core's.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  await main(process.argv.slice(2));
