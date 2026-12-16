import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TEAM_PATHS } from "../../scripts/project/gate.js";
import { ROOT } from "./doc-paths.js";

/**
 * What the handbook's tests share (M82 T82.9, T82.10, #1460): the pages, read
 * once, and the readers of a page's sections and tables. Two files use it:
 * `test/unit/handbook.test.ts`, which runs in a project's gate, and
 * `test/unit/handbook-team-paths.test.ts`, which does not, because its cases
 * look for the core team's working files in the tree.
 */

export const HANDBOOK = "docs/handbook";
export const ENTRY = `${HANDBOOK}/README.md`;
export const MAP = `${HANDBOOK}/where-things-live.md`;
export const CONTRACTS = `${HANDBOOK}/contracts.md`;
export const GUIDE = "docs/building-a-project.md";

export const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
export const pages = readdirSync(join(ROOT, HANDBOOK))
  .filter((name) => name.endsWith(".md"))
  .sort()
  .map((name) => `${HANDBOOK}/${name}`);
const text = new Map(pages.map((page) => [page, read(page)]));
export const page = (path: string) => text.get(path) ?? "";
export const everyPage = () => [...text.entries()];

/** The text of a page from the heading `heading` to the next heading of its level or higher. */
export function section(body: string, heading: string): string {
  const level = /^#+/.exec(heading)![0].length;
  const start = body.indexOf(`${heading}\n`);
  if (start < 0) throw new Error(`no section "${heading}"`);
  const rest = body.slice(start + heading.length + 1);
  const next = new RegExp(`^#{1,${level}} `, "m").exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

/** The body rows of the first table in `body`, as trimmed cells. */
export function tableRows(body: string): string[][] {
  const lines = body.split("\n");
  const first = lines.findIndex((line) => line.startsWith("|"));
  const rows: string[][] = [];
  for (const line of lines.slice(first + 2)) {
    if (!line.startsWith("|")) break;
    rows.push(
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );
  }
  return rows;
}

/** The backticked paths of a table's first cell. */
export const cellPaths = (cell: string) =>
  [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);

export const PAGE_ROOTS =
  /^(src|test|scripts|docs|prisma|deploy|ci|tools|\.claude|\.gitlab|\.githooks)\//;

/** Whether a path the handbook names is one of the core team's working files (#1460). */
export const isTeamPath = (path: string): boolean =>
  TEAM_PATHS.some((team) => (team.endsWith("/") ? path.startsWith(team) : path === team));
