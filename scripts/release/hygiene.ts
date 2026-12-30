import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
// @ts-expect-error -- the analyzer ships no type declarations.
import { analyzeCommits } from "@semantic-release/commit-analyzer";
import ts from "typescript";
import { isNotePath, KINDS, parseNote, type Kind, type UpgradeNote } from "./upgrade-notes.js";

/**
 * `release:hygiene` (M74 T74.3): two things a merge request must not forget.
 *
 * 1. The `breaking-change` label and a breaking commit marker (`type!:` or a
 *    `BREAKING CHANGE:` footer) go together. The label is what a reviewer
 *    sees; the marker is what semantic-release reads when it picks the next
 *    version. Whether the range is breaking is asked of the release's own
 *    commit analyzer, with `.releaserc.json`'s preset, so the two cannot
 *    disagree about what a marker is.
 * 2. A merge request that changes what an operator must do carries an upgrade
 *    note (docs/upgrade-notes/README.md): one that adds a migration, changes
 *    `src/config/env.schema.ts`, or changes a module manifest's `id` or
 *    `dependsOn`.
 * 3. The catalogue of extension points (`docs/extension-points.json`, M76
 *    T76.7) is compared with the base's, as `spec:diff` compares
 *    `openapi.json`. A stable or deprecated point that goes, or changes kind,
 *    or a stable one that stops being stable without being deprecated, needs
 *    the range to be a breaking one. An experimental point that goes needs an
 *    upgrade note of kind `module` (D-005 §1).
 *
 * The range is the merge base to HEAD, as `spec:diff` reads it. A merge
 * request pipeline clones 20 commits deep and a merge request can be far
 * longer, so a clone that does not reach the base is deepened first; one that
 * still does not reach it fails rather than checking part of the range.
 */

export const BREAKING_LABEL = "breaking-change";
const MIGRATION = /^prisma\/migrations\/([^/]+)\/migration\.sql$/;
const ENV_SCHEMA = "src/config/env.schema.ts";
/** A file that may declare a module's identity: its manifest, or its light half (D76.4). */
const MANIFEST = /^(src\/modules\/[^/]+)\/(module|unit)\.ts$/;
export const CATALOGUE = "docs/extension-points.json";

const REPO = join(import.meta.dirname, "../..");

const git = (cwd: string, args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** The analyzer's entry in `.releaserc.json`: the preset the release reads markers with. */
function analyzerConfig(): Record<string, unknown> {
  const config = JSON.parse(readFileSync(join(REPO, ".releaserc.json"), "utf8")) as {
    plugins: (string | [string, Record<string, unknown>])[];
  };
  const entry = config.plugins.find(
    (plugin) =>
      (Array.isArray(plugin) ? plugin[0] : plugin) === "@semantic-release/commit-analyzer",
  );
  if (entry === undefined) throw new Error(".releaserc.json names no commit analyzer");
  return Array.isArray(entry) ? entry[1] : {};
}

interface Commit {
  hash: string;
  message: string;
}

const SILENT = { log: () => undefined, error: () => undefined, warn: () => undefined };

async function releaseType(commits: readonly Commit[], cwd: string): Promise<string | null> {
  return (await analyzeCommits(analyzerConfig(), { commits, logger: SILENT, cwd })) as
    string | null;
}

/**
 * The commits of the range, merges left out, NEWEST first: the order
 * semantic-release hands the analyzer, whose revert filter drops a reverted
 * commit only when it meets the revert first.
 */
export function rangeCommits(cwd: string, base: string, head: string): Commit[] {
  return git(cwd, ["log", "--no-merges", "--format=%H%x1f%B%x1e", `${base}..${head}`])
    .split("\x1e")
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record !== "")
    .map((record) => {
      const [hash, message] = record.split("\x1f");
      return { hash: hash!, message: message!.trim() };
    });
}

/** An expression without the `satisfies`, `as` and parentheses around it. */
function unwrapped(node: ts.Expression): ts.Expression {
  let inner = node;
  while (
    ts.isSatisfiesExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isParenthesizedExpression(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}

/**
 * The `{ id, dependsOn }` a file declares, read from its source; null when it
 * declares none. A manifest declares it in `defineModule({ id, dependsOn })`;
 * a light half (`unit.ts`, D76.4) in the object it exports, which the manifest
 * spreads. The kernel's declares no id.
 */
export function moduleIdentity(
  path: string,
  source: string,
): { id: string; dependsOn: string[] } | null {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false);
  let found: { id: string; dependsOn: string[] } | null = null;
  const hasId = (node: ts.ObjectLiteralExpression) =>
    node.properties.some(
      (property) =>
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        property.name.text === "id",
    );
  const lightHalf = path.endsWith("/unit.ts");
  const visit = (node: ts.Node): void => {
    const unitObject =
      lightHalf && ts.isVariableDeclaration(node) && node.initializer
        ? unwrapped(node.initializer)
        : undefined;
    if (
      (ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "defineModule") ||
      (unitObject && ts.isObjectLiteralExpression(unitObject) && hasId(unitObject))
    ) {
      const argument = ts.isCallExpression(node) ? node.arguments[0] : unitObject;
      const literal = (name: string) =>
        argument && ts.isObjectLiteralExpression(argument)
          ? argument.properties.find(
              (property): property is ts.PropertyAssignment =>
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name) &&
                property.name.text === name,
            )?.initializer
          : undefined;
      const id = literal("id");
      const dependsOn = literal("dependsOn");
      if (
        !id ||
        !ts.isStringLiteralLike(id) ||
        !dependsOn ||
        !ts.isArrayLiteralExpression(dependsOn) ||
        !dependsOn.elements.every(ts.isStringLiteralLike)
      ) {
        throw new Error(
          `${path}: the module's id and dependsOn are not literals, and release:hygiene reads them from the source`,
        );
      }
      found = {
        id: id.text,
        dependsOn: dependsOn.elements.map((element) => (element as ts.StringLiteralLike).text),
      };
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const showAt = (cwd: string, revision: string, path: string): string | undefined => {
  const result = spawnSync("git", ["show", `${revision}:${path}`], { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout : undefined;
};

/**
 * The identity of the module in `dir`, read through `read` (a file's source,
 * or undefined where it has none): from its light half where it has one
 * (D76.4), else from its manifest. By module, not by file, so moving the
 * declaration from one to the other changes nothing.
 */
export function moduleIdentityIn(
  dir: string,
  read: (path: string) => string | undefined,
): { id: string; dependsOn: string[] } | null {
  for (const file of ["unit.ts", "module.ts"]) {
    const path = `${dir}/${file}`;
    const source = read(path);
    if (source !== undefined) return moduleIdentity(path, source);
  }
  return null;
}

const identityOf = (cwd: string, revision: string, dir: string) => {
  const identity = moduleIdentityIn(dir, (path) => showAt(cwd, revision, path));
  return identity === null
    ? "none"
    : JSON.stringify({ id: identity.id, dependsOn: [...identity.dependsOn].sort() });
};

interface CataloguedPoint {
  id: string;
  kind: string;
  stability: string;
}

/** The catalogue at a revision, by id; undefined where the file is not there or is not one. */
function catalogueAt(cwd: string, revision: string): Map<string, CataloguedPoint> | undefined {
  const text = showAt(cwd, revision, CATALOGUE);
  if (text === undefined) return undefined;
  try {
    const { points } = JSON.parse(text) as { points: CataloguedPoint[] };
    return new Map(points.map((point) => [point.id, point]));
  } catch {
    return undefined;
  }
}

/**
 * What the head's catalogue took from the base's: `breaking` are the changes
 * only a major may make, `experimental` the points that went with no promise
 * broken.
 */
export function catalogueChanges(
  before: ReadonlyMap<string, CataloguedPoint>,
  after: ReadonlyMap<string, CataloguedPoint>,
): { breaking: string[]; experimental: string[] } {
  const breaking: string[] = [];
  const experimental: string[] = [];
  for (const [id, was] of before) {
    const is = after.get(id);
    const gone = is === undefined ? "is removed" : is.kind !== was.kind ? "changes kind" : null;
    if (was.stability === "experimental") {
      if (gone) experimental.push(id);
      continue;
    }
    if (gone) breaking.push(`the ${was.stability} extension point ${id} ${gone}`);
    else if (was.stability === "stable" && is!.stability === "experimental") {
      breaking.push(`the stable extension point ${id} becomes experimental`);
    } else if (was.stability === "deprecated" && is!.stability === "experimental") {
      breaking.push(`the deprecated extension point ${id} becomes experimental`);
    }
  }
  return { breaking, experimental };
}

export interface HygieneInput {
  cwd: string;
  base: string;
  head: string;
  /** `null` where there is none to read: the label half is not checked. */
  labels: readonly string[] | null;
}

/** What is wrong with the range; empty when nothing is. */
export async function checkHygiene(input: HygieneInput): Promise<string[]> {
  const { cwd, base, head } = input;
  const findings: string[] = [];

  // 1. The label and the marker.
  const commits = rangeCommits(cwd, base, head);
  const labelled = input.labels?.includes(BREAKING_LABEL) ?? false;
  const breaking = (await releaseType(commits, cwd)) === "major";
  if (input.labels && labelled && !breaking) {
    findings.push(
      `The merge request is labelled ${BREAKING_LABEL}, and none of its ${commits.length} commit(s) ` +
        "carries a breaking marker (`type!:` or a `BREAKING CHANGE:` footer), so the release would " +
        "not be a major. Add the marker to the commit that breaks, or remove the label.",
    );
  }
  if (input.labels && !labelled && breaking) {
    const marked: string[] = [];
    for (const commit of [...commits].reverse()) {
      if ((await releaseType([commit], cwd)) === "major") {
        marked.push(`${commit.hash.slice(0, 8)} ${commit.message.split("\n")[0]}`);
      }
    }
    findings.push(
      `${marked.join("; ")}: a breaking marker, and the merge request is not labelled ` +
        `${BREAKING_LABEL}. Add the label (docs/api-versioning.md), or drop the marker. ` +
        "The label is read when the pipeline is created: run a new one after changing it.",
    );
  }

  // 2. The upgrade notes.
  const changes = git(cwd, ["diff", "--name-status", "-M", base, head])
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [status, ...paths] = line.split("\t");
      return { status: status!.charAt(0), from: paths[0]!, to: paths.at(-1)! };
    });
  const triggers = new Map<Kind, string[]>(KINDS.map((kind) => [kind, []]));
  const notes: UpgradeNote[] = [];
  const moduleDirs = new Set<string>();
  for (const change of changes) {
    const added = change.status === "A" || change.status === "R" || change.status === "C";
    const migration = MIGRATION.exec(change.to);
    if (added && migration) triggers.get("migration")!.push(`adds the migration ${migration[1]}`);
    if (change.from === ENV_SCHEMA || change.to === ENV_SCHEMA) {
      triggers.get("env")!.push(`changes ${ENV_SCHEMA}`);
    }
    for (const path of [change.from, change.to]) {
      const dir = MANIFEST.exec(path)?.[1];
      if (dir) moduleDirs.add(dir);
    }
    if (change.status !== "D" && isNotePath(change.to)) {
      const read = parseNote(change.to, showAt(cwd, head, change.to) ?? "");
      // Only an added note answers a trigger: a renamed one was written for another change.
      if (read.note && change.status === "A") notes.push(read.note);
      findings.push(...read.problems);
    }
  }
  for (const dir of [...moduleDirs].sort()) {
    if (identityOf(cwd, base, dir) !== identityOf(cwd, head, dir)) {
      triggers.get("module")!.push(`changes the id or dependsOn of the module in ${dir}/`);
    }
  }
  // 3. The catalogue of extension points. A base without one has made no
  // promise to compare with.
  const before = catalogueAt(cwd, base);
  const after = catalogueAt(cwd, head);
  if (before && after) {
    const changed = catalogueChanges(before, after);
    if (changed.breaking.length > 0 && !breaking) {
      findings.push(
        `In ${CATALOGUE}, ${changed.breaking.join("; ")}, and no commit carries a breaking ` +
          "marker. A stable point goes only in a major, after its deprecation window " +
          "(docs/support-policy.md); deprecate it, or mark the change breaking.",
      );
    }
    for (const id of changed.experimental) {
      triggers.get("module")!.push(`removes the experimental extension point ${id}`);
    }
  } else if (before && !after) {
    findings.push(`${CATALOGUE} is removed or unreadable: run \`npm run gen:extension-points\`.`);
  }
  for (const [kind, reasons] of triggers) {
    if (reasons.length > 0 && !notes.some((note) => note.kind === kind)) {
      findings.push(
        `The merge request ${reasons.join(", ")}, and adds no upgrade note of kind: ${kind} ` +
          "(docs/upgrade-notes/README.md).",
      );
    }
  }
  return findings;
}

/**
 * Make the whole range from `base` to `head` present, deepening a shallow
 * clone once; throw when `base` still is not an ancestor, rather than check
 * part of the range.
 *
 * 🔴 `base` being reachable does not make the range whole. A branch that
 * merged its target a few commits ago holds `base` within the clone's depth,
 * on the merge's second parent, while its own side is cut off further down:
 * the pipeline of !293 found `main`'s tip in a 20-deep clone, read 28 of the
 * range's 153 commits, missed the one breaking marker among the other 125 and
 * failed the label for having none. So a shallow clone is whole here only when
 * every commit it was cut at lies at or below `base`.
 */
export function ensureHistory(cwd: string, base: string, head: string): void {
  const ancestor = (older: string, newer: string) =>
    spawnSync("git", ["merge-base", "--is-ancestor", older, newer], { cwd }).status === 0;
  const shallow = () => git(cwd, ["rev-parse", "--is-shallow-repository"]).trim() === "true";
  const cutInsideTheRange = () => {
    const file = join(cwd, git(cwd, ["rev-parse", "--git-path", "shallow"]).trim());
    const boundaries = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
    return boundaries
      .map((line) => line.trim())
      .filter((sha) => sha !== "" && ancestor(sha, head))
      .some((sha) => !ancestor(sha, base));
  };
  if (shallow() && (!ancestor(base, head) || cutInsideTheRange())) {
    git(cwd, ["fetch", "--quiet", "--unshallow", "origin"]);
  }
  if (!ancestor(base, head)) {
    throw new Error(`the merge base ${base} is not an ancestor of ${head} in this clone`);
  }
}

/**
 * `--base <rev>` and `--labels a,b`, or the pipeline's variables. No labels at
 * all (the merge queue, a local run) is `null` and not an empty list: an empty
 * list would fail a breaking change that its pull request did label.
 */
export function inputFrom(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): { base?: string; labels: string[] | null } {
  const option = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const base = option("--base") ?? env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
  const given = option("--labels") ?? env.CI_MERGE_REQUEST_LABELS;
  const labels =
    given === undefined
      ? null
      : given
          .split(",")
          .map((label) => label.trim())
          .filter((label) => label !== "");
  return { ...(base ? { base } : {}), labels };
}

async function main(): Promise<void> {
  const { base, labels } = inputFrom(process.argv.slice(2), process.env);
  if (!base) {
    console.error(
      "release:hygiene: no range. On a merge request pipeline it is CI_MERGE_REQUEST_DIFF_BASE_SHA; " +
        "locally: npm run release:hygiene -- --base origin/main [--labels breaking-change]",
    );
    process.exitCode = 1;
    return;
  }
  ensureHistory(process.cwd(), base, "HEAD");
  const findings = await checkHygiene({ cwd: process.cwd(), base, head: "HEAD", labels });
  const range = `${base.slice(0, 8)}..HEAD`;
  if (findings.length === 0) {
    console.log(
      `release:hygiene: ${range} passes (labels: ${labels === null ? "not given, so not compared with the commit markers" : labels.join(", ") || "none"}).`,
    );
    return;
  }
  console.error(`release:hygiene: ${range} fails.\n`);
  for (const finding of findings) console.error(`- ${finding}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(`release:hygiene: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
