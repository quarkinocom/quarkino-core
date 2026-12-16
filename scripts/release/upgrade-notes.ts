import { execFileSync } from "node:child_process";
import { parse } from "yaml";

/**
 * Upgrade notes (M74 T74.3, docs/upgrade-notes/README.md): what an operator
 * must know before moving an instance past a change, one file per change,
 * written in the merge request that makes it.
 *
 * `release:hygiene` requires one when a merge request adds a migration,
 * changes the env schema or changes a module's `id` or `dependsOn`. The
 * release job's notes plugin (`upgrade-notes.mjs`, which loads this file)
 * puts into the GitLab release every note ADDED since the previous release,
 * read from git, so nothing is moved by hand and a note cannot reach a second
 * release.
 */

export const NOTES_DIR = "docs/upgrade-notes";
export const KINDS = ["migration", "env", "module"] as const;
export const ACTIONS = ["required", "none"] as const;
export type Kind = (typeof KINDS)[number];
export type Action = (typeof ACTIONS)[number];

export interface UpgradeNote {
  path: string;
  slug: string;
  kind: Kind;
  action: Action;
  body: string;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FRONT_MATTER = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/;

/** A file directly in `docs/upgrade-notes/` that is a note: every `.md` but the README. */
export function isNotePath(path: string): boolean {
  const name = path.startsWith(`${NOTES_DIR}/`) ? path.slice(NOTES_DIR.length + 1) : undefined;
  return name !== undefined && !name.includes("/") && name.endsWith(".md") && name !== "README.md";
}

/** A note's file, read: the note, or what is wrong with it (each problem names the file). */
export function parseNote(
  path: string,
  text: string,
): { note: UpgradeNote; problems: [] } | { note?: undefined; problems: string[] } {
  const slug = path.slice(NOTES_DIR.length + 1, -".md".length);
  const problems: string[] = [];
  if (!SLUG.test(slug)) {
    problems.push(`${path}: the name is not lower-case words joined by single hyphens`);
  }
  const match = FRONT_MATTER.exec(text.replace(/\r\n/g, "\n"));
  if (!match) {
    return {
      problems: [...problems, `${path}: no front matter (--- kind: …, action: … ---) at the top`],
    };
  }
  let front: unknown;
  try {
    front = parse(match[1]!);
  } catch (error) {
    return {
      problems: [
        ...problems,
        `${path}: the front matter is not YAML (${(error as Error).message})`,
      ],
    };
  }
  const fields = (typeof front === "object" && front !== null ? front : {}) as Record<
    string,
    unknown
  >;
  for (const key of Object.keys(fields)) {
    if (key !== "kind" && key !== "action") {
      problems.push(`${path}: the front matter has "${key}"; only kind and action are read`);
    }
  }
  const { kind, action } = fields;
  if (!KINDS.includes(kind as Kind)) {
    problems.push(`${path}: kind is ${JSON.stringify(kind)}, not one of ${KINDS.join(", ")}`);
  }
  if (!ACTIONS.includes(action as Action)) {
    problems.push(`${path}: action is ${JSON.stringify(action)}, not one of ${ACTIONS.join(", ")}`);
  }
  const body = match[2]!.trim();
  if (body === "") {
    problems.push(
      action === "required"
        ? `${path}: action is required and the body is empty: say what the operator must do`
        : `${path}: the body is empty: say what changed, and why nothing needs doing`,
    );
  }
  if (problems.length > 0) return { problems };
  return { note: { path, slug, kind: kind as Kind, action: action as Action, body }, problems: [] };
}

const GROUPS: [Action, string][] = [
  ["required", "Action required"],
  ["none", "No action needed"],
];

/** The release notes' section: the notes grouped by action, required first; nothing when none. */
export function renderNotes(notes: readonly UpgradeNote[]): string {
  if (notes.length === 0) return "";
  const lines = ["### Upgrade notes"];
  for (const [action, title] of GROUPS) {
    const group = notes
      .filter((note) => note.action === action)
      .sort((a, b) => a.slug.localeCompare(b.slug));
    if (group.length === 0) continue;
    lines.push("", `#### ${title}`);
    for (const note of group) {
      const body = note.body
        .split("\n")
        .map((line) => (line === "" ? "" : `  ${line}`))
        .join("\n");
      lines.push("", `- **\`${note.slug}\`** (${note.kind})`, "", body);
    }
  }
  return `${lines.join("\n")}\n`;
}

const git = (cwd: string, args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/**
 * The notes added between two commits, by path. With no `from` (the first
 * release), every note at `to`. A rename is not an addition: a note renamed
 * after it was released is not released again.
 */
export function addedNotePaths(cwd: string, from: string | undefined, to: string): string[] {
  const out =
    from === undefined
      ? git(cwd, ["ls-tree", "-r", "--name-only", to, "--", NOTES_DIR])
      : git(cwd, ["diff", "--name-only", "-M", "--diff-filter=A", from, to, "--", NOTES_DIR]);
  return out
    .split("\n")
    .filter((path) => path !== "" && isNotePath(path))
    .sort();
}

/** The notes added between two commits, read at `to`; a malformed one throws. */
export function readAddedNotes(cwd: string, from: string | undefined, to: string): UpgradeNote[] {
  const notes: UpgradeNote[] = [];
  const problems: string[] = [];
  for (const path of addedNotePaths(cwd, from, to)) {
    const read = parseNote(path, git(cwd, ["show", `${to}:${path}`]));
    if (read.note) notes.push(read.note);
    else problems.push(...read.problems);
  }
  if (problems.length > 0) {
    throw new Error(`upgrade notes: ${problems.join("; ")}`);
  }
  return notes;
}

interface NotesContext {
  cwd: string;
  lastRelease: { gitHead?: string };
  nextRelease: { gitHead: string };
}

/** The oldest commit before `to` that carries a `v*` tag: where the first release was cut. */
export function firstTaggedCommit(cwd: string, to: string): string | undefined {
  const out = git(cwd, [
    "log",
    "--reverse",
    "--simplify-by-decoration",
    "--decorate-refs=refs/tags/v*",
    "--format=%H %D",
    to,
  ]);
  for (const line of out.split("\n")) {
    const [hash, ...refs] = line.split(" ");
    if (hash && refs.join(" ").includes("tag: v")) return hash;
  }
  return undefined;
}

/**
 * The first release's section, in place of its notes. With no earlier release
 * there is no instance to upgrade, and every note in the folder would be
 * listed: on the public line that began at 1.0.0-rc.1, 43 notes written for a
 * private pre-release line no public instance ever ran. The notes stay in the
 * folder, and every later release lists the ones added since the release
 * before it.
 */
export const FIRST_RELEASE_NOTE =
  "### Upgrade notes\n\nThe first release: there is no earlier release to upgrade from, so it " +
  "carries no upgrade notes. Install it as `docs/install.md` says.\n";

/**
 * semantic-release's `generateNotes` step. Its output is appended to the
 * conventional-commits notes. A malformed note fails the release rather than
 * vanishing from it; `release:hygiene` has already refused it on its merge
 * request, so this is the second line.
 */
export function generateNotes(_config: unknown, context: NotesContext): string {
  let from = context.lastRelease.gitHead;
  if (from === undefined) {
    // No last release on this branch. On `stable`, before its first release,
    // that is semantic-release ignoring the candidates: the stable 1.0.0
    // carries every note added since the first of them. With no tag at all,
    // this is the very first release.
    from = firstTaggedCommit(context.cwd, context.nextRelease.gitHead);
    if (from === undefined) return FIRST_RELEASE_NOTE;
  }
  return renderNotes(readAddedNotes(context.cwd, from, context.nextRelease.gitHead));
}
