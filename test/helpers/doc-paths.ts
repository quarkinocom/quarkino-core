import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

/**
 * What a page of the documentation names, read the way a test can hold it to
 * the tree (M80 T80.14, M82 T82.9): the files it links, the repository paths it
 * writes in backticks, the npm commands it tells a reader to run, the release
 * tags it names, and the decisions it cites.
 *
 * A page rots when the code moves. A test built from these fails when a page
 * names a file that is gone, a command `package.json` no longer has, a tag
 * that was never cut, or a decision that has no record. Behaviour is caught
 * elsewhere; this is the part a page can be wrong about by itself.
 */

export const ROOT = process.cwd();

/**
 * The folders that are a project's own (`scripts/project/core-untouched.ts`):
 * they do not exist in the core, so a page may name a path under one that the
 * core's tree cannot hold.
 */
const PROJECT_PATH =
  /^(src\/projects\/(?!index\.ts$)|test\/projects\/|docs\/projects\/|projects\/)/;

/**
 * A path with a placeholder, a glob or a space names a shape, not a file; and
 * a path under a project's folder does not exist in the core.
 */
export const isLiteral = (path: string): boolean =>
  !/[<>*…{}]|\s/.test(path) && !PROJECT_PATH.test(path);

/** Every relative link of `text`, written on the page `page`, as a path from the root. */
export function linkedPaths(page: string, text: string): string[] {
  return [...text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
    .map((match) => match[1]!)
    .filter((target) => !/^[a-z]+:/.test(target))
    .map((target) => normalize(join(dirname(page), target)));
}

/** Every relative link of `text` to a heading, as `{ path, anchor }`. */
export function linkedAnchors(page: string, text: string): { path: string; anchor: string }[] {
  return [...text.matchAll(/\]\(([^)#\s]*)#([^)\s]+)\)/g)]
    .filter((match) => !/^[a-z]+:/.test(match[1]!))
    .map((match) => ({
      path: match[1] === "" ? page : normalize(join(dirname(page), match[1]!)),
      anchor: match[2]!,
    }));
}

/**
 * The anchors GitLab gives a Markdown page's headings: lower case, every
 * character that is not a letter, a digit, `_` or `-` dropped, each space a
 * hyphen, a run of hyphens one. A heading met twice gets `-1`, `-2`.
 */
export function headingAnchors(text: string): Set<string> {
  const seen = new Map<string, number>();
  const anchors = new Set<string>();
  const prose = text.replace(/^```[\s\S]*?^```/gm, "");
  for (const [, heading] of prose.matchAll(/^#{1,6} (.+)$/gm)) {
    const base = heading!
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/\s/g, "-")
      .replace(/-+/g, "-");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

/** Every repository path of `text` written in backticks, under one of `roots`. */
export function namedPaths(text: string, roots: RegExp): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)]
    .map((match) => match[1]!)
    .filter((path) => roots.test(path) && isLiteral(path));
}

/**
 * Every script name of an `npm run <name>` in `text`, and each command npm runs
 * without a script (`npm ci`, `npm test`). "npm packages" in a sentence is not
 * a command.
 */
export function npmCommands(text: string): string[] {
  return [
    ...new Set(
      [...text.matchAll(/\bnpm (?:run ([a-z][a-z0-9:-]*)|(ci|test)\b)/g)].map(
        (match) => match[1] ?? match[2]!,
      ),
    ),
  ];
}

/** The commands npm runs without a script of that name. */
const BUILT_IN = new Set(["ci", "test"]);

/** Of `commands`, those `package.json` has no script for. */
export function unknownCommands(commands: readonly string[]): string[] {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  return commands.filter((name) => !BUILT_IN.has(name) && !(name in scripts));
}

/** Every release tag `text` names: `vX.Y.Z`, or a candidate `vX.Y.Z-rc.N`. */
export function namedTags(text: string): string[] {
  return [...new Set([...text.matchAll(/\bv\d+\.\d+\.\d+(?:-rc\.\d+)?\b/g)].map((m) => m[0]))];
}

/**
 * The release tags this clone holds, or `null` when it is shallow. A shallow
 * clone (a merge request pipeline fetches twenty commits) holds only the tags
 * that point into what it fetched, so a tag missing from it may well exist:
 * the answer there is "not known", never "missing".
 */
export function cloneTags(): Set<string> | null {
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (git(["rev-parse", "--is-shallow-repository"]).trim() === "true") return null;
  return new Set(git(["tag", "--list", "v*"]).split("\n").filter(Boolean));
}

/** The ADRs on file, by number: `D-009` → `docs/decisions/D-009-starting-a-project.md`. */
export function decisionRecords(): Map<string, string> {
  const records = new Map<string, string>();
  for (const name of readdirSync(join(ROOT, "docs/decisions"))) {
    const number = /^(D-\d{3})-.+\.md$/.exec(name)?.[1];
    if (number) records.set(number, `docs/decisions/${name}`);
  }
  return records;
}

/** Every ADR `text` cites by number (`D-009`), and every decision by id (`D82.2`). */
export function citedDecisions(text: string): { records: string[]; decisions: string[] } {
  return {
    records: [...new Set([...text.matchAll(/\bD-\d{3}\b/g)].map((m) => m[0]))],
    decisions: [...new Set([...text.matchAll(/\bD\d{2,3}\.\d+\b/g)].map((m) => m[0]))],
  };
}

/** Every file under `dir`, as a path from the root. */
export function filesUnder(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}
