/**
 * `npm run changes -- --since <ref>`: what changed for a client since `<ref>`,
 * so a reader catches up from where they stopped instead of reading every
 * document again.
 *
 * The admin panel, a product's front end or a design review records the ref it
 * last read (a release tag such as `v1.0.0-rc.2`, or a commit), and asks this
 * for everything since. It reads only committed files at two refs and git's
 * history, and boots nothing:
 *
 * - operations added, removed and changed in shape, from the committed OpenAPI
 *   documents (the same comparison as `spec:diff`), grouped by the admin
 *   panel's screen (`docs/admin-panel/screens.json`) or, outside `/admin`, by
 *   journey folder (`docs/journeys/manifest.json`);
 * - changes of meaning, which no comparison of schemas can see: the sections
 *   added to `docs/api-versioning.md`;
 * - the documents to read again: the journey files and the admin panel's
 *   screen sections that changed.
 *
 *   npm run changes -- --since v1.0.0-rc.2
 *   npm run changes -- --since v1.0.0-rc.2 --to main --out /tmp/changes.md
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { compareSpecs, type SpecChange } from "../spec-diff/lib.js";

const SPEC = "docs/endpoints/openapi.json";
const SCREENS = "docs/admin-panel/screens.json";
const SCREENS_DOC = "docs/admin-panel/screens.md";
const MANIFEST = "docs/journeys/manifest.json";
const VERSIONING = "docs/api-versioning.md";
const METHODS = ["get", "post", "put", "patch", "delete"] as const;
/** A detail shared by this many operations is reported once, as a change across the API. */
export const ACROSS_THE_API = 20;

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });

/** A file at a ref, or the working tree's when `ref` is null; null when absent there. */
function fileAt(ref: string | null, path: string): string | null {
  if (ref === null) return readFileSync(path, "utf8");
  try {
    return git("show", `${ref}:${path}`);
  } catch {
    return null;
  }
}

interface Screen {
  id: string;
  title: string;
  match: string[];
}
type Manifest = Record<string, { title: string; operations: string[] }>;

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** The screen that owns an `/admin` path: the longest `match` prefix, as `gen-admin-panel-index.mjs` decides. */
export function screenOf(path: string, screens: readonly Screen[]): Screen | undefined {
  return screens
    .flatMap((screen) => screen.match.map((prefix) => ({ screen, prefix })))
    .filter(({ prefix }) => under(path, prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0]?.screen;
}

/** Every `METHOD /path` of an OpenAPI document. */
export function operationsOf(spec: {
  paths?: Record<string, Record<string, unknown>>;
}): Set<string> {
  const ids = new Set<string>();
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of METHODS) if (item[method]) ids.add(`${method.toUpperCase()} ${path}`);
  }
  return ids;
}

/** The `### ` headings a unified diff of a Markdown file adds. */
export function addedHeadings(diff: string): string[] {
  return diff
    .split("\n")
    .filter((line) => line.startsWith("+### "))
    .map((line) => line.slice(5).trim());
}

/**
 * The `### ` heading of `doc` above each line a diff touched (`@@ -a,b +c,d @@`
 * hunks of the new file): which sections of a long document changed.
 */
export function touchedSections(doc: string, diff: string): string[] {
  const lines = doc.split("\n");
  const headingAt: (string | null)[] = [];
  let current: string | null = null;
  for (const line of lines) {
    if (line.startsWith("### ")) current = line.slice(4).trim();
    headingAt.push(current);
  }
  const touched = new Set<string>();
  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let n = Math.max(start, 1); n < start + Math.max(count, 1); n++) {
      const heading = headingAt[n - 1];
      if (heading) touched.add(heading);
    }
  }
  return [...touched];
}

/** A GitHub anchor for a Markdown heading, as GitHub derives it. */
const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

export interface Report {
  since: string;
  to: string;
  added: string[];
  removed: string[];
  changed: Map<string, SpecChange[]>;
  /** A change made to many operations at once, told once: its detail and how many it reached. */
  acrossTheApi: { detail: string; count: number }[];
  meaning: string[];
  journeys: string[];
  screenSections: string[];
  otherPanelDocs: string[];
}

export function buildReport(since: string, to: string | null): Report {
  const before = JSON.parse(fileAt(since, SPEC) ?? '{"paths":{}}');
  const after = JSON.parse(fileAt(to, SPEC) ?? '{"paths":{}}');
  const was = operationsOf(before);
  const now = operationsOf(after);
  const added = [...now].filter((id) => !was.has(id)).sort();
  const removed = [...was].filter((id) => !now.has(id)).sort();
  const all = new Map<string, SpecChange[]>();
  for (const change of compareSpecs(before, after)) {
    const id = `${change.operation} ${change.path}`;
    if (added.includes(id) || removed.includes(id) || change.operation === "—") continue;
    all.set(id, [...(all.get(id) ?? []), change]);
  }
  // A detail that reached many operations is one change of the API, not of each.
  const reach = new Map<string, number>();
  for (const changes of all.values()) {
    for (const detail of new Set(changes.map((change) => change.detail))) {
      reach.set(detail, (reach.get(detail) ?? 0) + 1);
    }
  }
  const wide = new Set([...reach].filter(([, count]) => count >= ACROSS_THE_API).map(([d]) => d));
  const changed = new Map<string, SpecChange[]>();
  for (const [id, changes] of all) {
    const own = changes.filter((change) => !wide.has(change.detail));
    if (own.length > 0) changed.set(id, own);
  }
  const acrossTheApi = [...wide]
    .map((detail) => ({ detail, count: reach.get(detail)! }))
    .sort((a, b) => b.count - a.count);
  const range = to === null ? [since] : [since, to];
  const meaning = addedHeadings(git("diff", ...range, "--", VERSIONING));
  const journeys = git("diff", "--name-status", ...range, "--", "docs/journeys")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.replace(/\t/g, " "));
  const screensDoc = fileAt(to, SCREENS_DOC) ?? "";
  const screenSections = touchedSections(
    screensDoc,
    git("diff", "-U0", ...range, "--", SCREENS_DOC),
  );
  const otherPanelDocs = git("diff", "--name-only", ...range, "--", "docs/admin-panel")
    .split("\n")
    .filter((file) => file && file !== SCREENS_DOC && file !== SCREENS);
  const label = (ref: string | null) =>
    ref === null ? "the working tree" : `${ref} (${git("rev-parse", "--short", ref).trim()})`;
  return {
    since: label(since),
    to: label(to),
    added,
    removed,
    changed,
    acrossTheApi,
    meaning,
    journeys,
    screenSections,
    otherPanelDocs,
  };
}

export function renderReport(
  report: Report,
  screens: readonly Screen[],
  manifest: Manifest,
): string {
  const folderOf = new Map<string, string>();
  for (const [folder, { title, operations }] of Object.entries(manifest)) {
    for (const id of operations) folderOf.set(id, `${folder} — ${title}`);
  }
  const groupOf = (id: string) => {
    const path = id.slice(id.indexOf(" ") + 1);
    if (under(path, "/admin")) {
      const screen = screenOf(path, screens);
      return screen ? `Screen \`${screen.id}\` — ${screen.title}` : "Admin, no screen yet";
    }
    return `Journeys ${folderOf.get(id) ?? "(not in the manifest yet)"}`;
  };
  const groups = new Map<string, string[]>();
  const put = (id: string, line: string) =>
    groups.set(groupOf(id), [...(groups.get(groupOf(id)) ?? []), line]);
  for (const id of report.added) put(id, `- **added** \`${id}\``);
  for (const id of report.removed) put(id, `- **removed** \`${id}\``);
  for (const [id, changes] of report.changed) {
    put(id, `- **changed** \`${id}\``);
    for (const change of changes) put(id, `  - ${change.severity}: ${change.detail}`);
  }

  const out: string[] = [];
  out.push(`# What changed since ${report.since}`, "");
  out.push(`Up to ${report.to}.`, "");
  out.push(
    `${report.added.length} operations added, ${report.removed.length} removed, ` +
      `${report.changed.size} changed in shape, ${report.acrossTheApi.length} changes across the whole API; ` +
      `${report.meaning.length} change notes; ` +
      `${report.journeys.length} journey files and ${report.screenSections.length} panel screen sections touched.`,
    "",
  );
  out.push(
    "Read the operations and the change notes first, then only the documents listed at the end.",
    "",
  );
  out.push("## Across the whole API", "");
  if (report.acrossTheApi.length === 0) out.push("None.");
  for (const { detail, count } of report.acrossTheApi)
    out.push(`- ${detail} (${count} operations)`);
  out.push("", "## Operations, by screen and journey", "");
  if (groups.size === 0) out.push("None.", "");
  for (const group of [...groups.keys()].sort()) {
    out.push(`### ${group}`, "", ...groups.get(group)!, "");
  }
  out.push(
    "## Changes of meaning",
    "",
    "What no schema comparison shows: what a call now does or refuses. Each is a section of " +
      `[\`${VERSIONING}\`](../${VERSIONING}).`,
    "",
  );
  if (report.meaning.length === 0) out.push("None.");
  for (const heading of report.meaning)
    out.push(`- [${heading}](../${VERSIONING}#${anchor(heading)})`);
  out.push("", "## Documents to read again", "", "### Admin panel screens", "");
  if (report.screenSections.length === 0) out.push("None.");
  for (const section of report.screenSections) {
    out.push(`- [${section}](../${SCREENS_DOC}#${anchor(section)})`);
  }
  for (const file of report.otherPanelDocs) out.push(`- \`${file}\``);
  out.push("", "### Journeys", "");
  if (report.journeys.length === 0) out.push("None.");
  for (const line of report.journeys) {
    const [status, ...files] = line.split(" ");
    const word = { A: "new", M: "changed", D: "removed" }[status!.charAt(0)] ?? status;
    out.push(`- ${word}: \`${files.join(" → ")}\``);
  }
  return `${out.join("\n")}\n`;
}

function main() {
  const { values } = parseArgs({
    options: { since: { type: "string" }, to: { type: "string" }, out: { type: "string" } },
  });
  const since = values.since ?? git("describe", "--tags", "--abbrev=0", "--match", "v*").trim();
  const to = values.to ?? null;
  const screens = (JSON.parse(fileAt(to, SCREENS) ?? '{"screens":[]}') as { screens: Screen[] })
    .screens;
  const manifest = JSON.parse(fileAt(to, MANIFEST) ?? "{}") as Manifest;
  const text = renderReport(buildReport(since, to), screens, manifest);
  if (values.out) writeFileSync(values.out, text);
  else process.stdout.write(text);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
