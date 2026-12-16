import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PROJECT_FILE, ProjectFileError, readProjectFile, resolveBase } from "./project-file.js";

/**
 * A project's own npm dependencies (M82 T82.5, D82.7).
 *
 *     npm run project:deps                    # package.json, the lockfile and node_modules
 *     npm run project:deps -- --lockfile-only # the two files, and nothing installed
 *
 * `package.json` and `package-lock.json` are the core's files, and a project
 * that needs a library (a provider's SDK, a parser) would otherwise edit them
 * and fail its own first rule, or vendor the code with no updates and no
 * licence check. So a project declares what it ships in `projects/project.json`:
 *
 * ```json
 * { "dependencies": { "some-sdk": "4.2.1" } }
 * ```
 *
 * and this command writes exactly those, at exactly those versions, on top of
 * the core release's two files: it starts from the release's `package.json`
 * and lockfile and runs `npm install --save-exact` for the declared packages.
 * The two files are then a function of the release and the declaration, so a
 * rebase that conflicts in them is resolved by taking the core's and running
 * this again, as `RELEASED.lock` is by `db:lock`.
 *
 * `project:check` holds the result (`packageProblems`): `package.json` equals
 * the release's, plus exactly the declared entries under `dependencies`, and
 * the lockfile changes only beside such a change. `licences:check`, in the
 * project gate, judges the declared packages as it judges the core's.
 *
 * Runtime dependencies only: a project's dev dependency is IDEA-82.5.
 */

export type PackageJson = Record<string, unknown> & { dependencies?: Record<string, string> };

const EXACT = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Why `head` is not the release's `package.json` plus exactly `declared`,
 * one line per key; empty when it is. Compared by key, never by text: npm
 * rewrites the file's layout as it pleases.
 */
export function packageProblems(
  base: PackageJson,
  head: PackageJson,
  declared: Readonly<Record<string, string>>,
): string[] {
  const problems: string[] = [];
  const keys = new Set([...Object.keys(base), ...Object.keys(head)]);
  for (const key of [...keys].sort()) {
    if (key === "dependencies") continue;
    if (!same(base[key], head[key])) {
      problems.push(
        `package.json "${key}": changed. A project changes only "dependencies", by ${PROJECT_FILE}.`,
      );
    }
  }
  const before = base.dependencies ?? {};
  const after = head.dependencies ?? {};
  for (const [name, version] of Object.entries(before)) {
    if (!(name in after)) {
      problems.push(`package.json dependency "${name}": the core's, removed.`);
    } else if (after[name] !== version) {
      problems.push(
        `package.json dependency "${name}": the core's, changed from ${version} to ${after[name]}.`,
      );
    }
  }
  for (const [name, version] of Object.entries(after)) {
    if (name in before) continue;
    if (!(name in declared)) {
      problems.push(
        `package.json dependency "${name}": not declared. A project's dependency is an exact ` +
          `version, declared in ${PROJECT_FILE}, and written by npm run project:deps.`,
      );
    } else if (declared[name] !== version) {
      problems.push(
        `package.json dependency "${name}": ${version}, and ${PROJECT_FILE} declares ` +
          `${declared[name]}. A project's dependency is an exact version, declared in ` +
          `${PROJECT_FILE}, and written by npm run project:deps.`,
      );
    }
  }
  for (const name of Object.keys(declared)) {
    if (name in before) {
      problems.push(
        `${PROJECT_FILE} declares "${name}", which the core already depends on: the core's ` +
          "version is the one. Remove the declaration.",
      );
    } else if (!(name in after)) {
      problems.push(
        `${PROJECT_FILE} declares "${name}", and package.json does not have it: run npm run project:deps.`,
      );
    }
  }
  return problems;
}

/** The declarations `project:deps` refuses before it installs anything. */
export function declarationProblems(
  base: PackageJson,
  declared: Readonly<Record<string, string>>,
): string[] {
  const core = { ...(base.dependencies ?? {}), ...((base.devDependencies as object) ?? {}) };
  return Object.entries(declared).flatMap(([name, version]) => [
    ...(name in core
      ? [
          `"${name}" is the core's dependency (${(core as Record<string, string>)[name]}): the ` +
            "core's version is the one. Remove it from the declaration.",
        ]
      : []),
    ...(EXACT.test(version) ? [] : [`"${name}": ${version} is not an exact version.`]),
  ]);
}

/** A file at a ref, as git has it. */
export function fileAt(ref: string, path: string, root = process.cwd()): string {
  return execFileSync("git", ["show", `${ref}:${path}`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function main(argv: readonly string[]): number {
  const lockfileOnly = argv.includes("--lockfile-only");
  const root = process.cwd();
  const file = readProjectFile(root);
  if (file === null) {
    console.error(`project:deps: no ${PROJECT_FILE}, so nothing is declared.`);
    return 2;
  }
  const { base } = resolveBase(undefined, "project:deps", root);
  const basePackage = fileAt(base, "package.json", root);
  const refused = declarationProblems(JSON.parse(basePackage) as PackageJson, file.dependencies);
  if (refused.length > 0) {
    console.error(
      `project:deps: ${PROJECT_FILE} declares what it may not:\n  ${refused.join("\n  ")}`,
    );
    return 1;
  }
  // From the release's two files, every time: the result depends on the
  // release and the declaration, and on nothing a previous run left.
  writeFileSync(join(root, "package.json"), basePackage);
  writeFileSync(join(root, "package-lock.json"), fileAt(base, "package-lock.json", root));
  const packages = Object.entries(file.dependencies).map(([name, version]) => `${name}@${version}`);
  const args = [
    "install",
    ...(lockfileOnly ? ["--package-lock-only"] : []),
    ...(packages.length > 0 ? ["--save-exact", ...packages] : []),
  ];
  console.log(`project:deps: the files of ${base}, then npm ${args.join(" ")}`);
  const result = spawnSync("npm", args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) return result.status ?? 1;
  console.log(
    `project:deps: ${packages.length} declared ${packages.length === 1 ? "dependency" : "dependencies"} ` +
      "written into package.json and the lockfile. Commit both.",
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    if (!(error instanceof ProjectFileError)) throw error;
    console.error(error.message);
    process.exit(error.exitCode);
  }
}
