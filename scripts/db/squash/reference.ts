import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { differences, type Snapshot } from "../../../test/helpers/reference-parity.js";
import { assertSquashDatabase } from "./guard.js";

/**
 * The squash's reference comparison (M73 T73.5 ST4): what an install writes on
 * the chain's database and on the baseline's.
 *
 * Two questions, both needed:
 *
 * 1. Does install give back every row the chain's migrations inserted? A's
 *    rows as the chain left them, then A emptied and installed: a row the
 *    chain inserted and install does not write is named (AC3). This is M71
 *    T71.5's parity, asked of the whole chain for the last time before the
 *    squash deletes it. It needs the emptying: kept, the chain's rows are
 *    still there after install, and the comparison adopts instead of
 *    comparing (AC7).
 * 2. Does install write the same rows on both schemas? A and B each emptied
 *    and installed, compared row by row over the reference tables and by row
 *    count over every table.
 */

export interface ReferenceSide {
  before: Snapshot;
  after: Snapshot;
  counts: Record<string, number>;
}

/**
 * What bootstrap writes with fresh ids and times, so it is compared by row
 * count and not row by row (AC8). Named here so the report can name them.
 */
export const COUNTED_ONLY = [
  "users (the owner)",
  "role_assignments (the owner's)",
  "instance_bootstrap",
  "dashboard_widgets (the owner's starter layout)",
  "reference_data_ledger (applied-at times)",
  "organizations and organization_key_claims (the root)",
] as const;

const REPO = join(import.meta.dirname, "../../..");

export function runReferenceSide(
  url: string,
  options: { keepRows?: boolean; env?: NodeJS.ProcessEnv } = {},
): ReferenceSide {
  assertSquashDatabase(url);
  const dir = join(REPO, "node_modules/.cache/squash");
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `reference-${process.pid}-${Date.now()}.json`);
  execFileSync(
    "npx",
    [
      "--no",
      "tsx",
      join(REPO, "scripts/db/squash/reference-side.ts"),
      "--out",
      out,
      ...(options.keepRows ? ["--keep-rows"] : []),
    ],
    {
      cwd: REPO,
      encoding: "utf8",
      env: {
        ...(options.env ?? process.env),
        DATABASE_URL: url,
        SQUASH_PARENT_DATABASE_URL: (options.env ?? process.env).DATABASE_URL,
      },
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  try {
    return JSON.parse(readFileSync(out, "utf8")) as ReferenceSide;
  } finally {
    rmSync(out, { force: true });
  }
}

/** `after`, narrowed to the rows `before` has. */
function onlyRowsOf(before: Snapshot, after: Snapshot): Snapshot {
  return Object.fromEntries(
    Object.entries(after).map(([table, rows]) => [
      table,
      Object.fromEntries(Object.entries(rows).filter(([key]) => key in (before[table] ?? {}))),
    ]),
  );
}

const rowsIn = (snapshot: Snapshot) =>
  Object.values(snapshot).reduce((sum, rows) => sum + Object.keys(rows).length, 0);

/**
 * What the comparison read, for the report: a green over nothing must not
 * look like a green over everything.
 */
export function referenceMeasures(a: ReferenceSide, b: ReferenceSide): string {
  return (
    `${rowsIn(a.before)} reference row(s) the chain inserted, then ${rowsIn(a.after)} after install on A ` +
    `and ${rowsIn(b.after)} on B, over ${Object.keys(a.after).length} reference table(s); ` +
    `row counts over ${Object.keys(a.counts).length} table(s)`
  );
}

/** One line per difference, each naming the table and the row's key. Empty when both hold. */
export function referenceFindings(a: ReferenceSide, b: ReferenceSide): string[] {
  const lost = differences(a.before, onlyRowsOf(a.before, a.after)).map((line) =>
    line.endsWith(": only in A")
      ? `reference: ${line.replace(/: only in A$/, "")}: the chain inserted it, and install does not write it`
      : `reference: ${line}: install writes another value than the chain inserted`,
  );
  const schemas = differences(a.after, b.after).map((line) =>
    line.endsWith(": only in A")
      ? `reference: ${line.replace(/: only in A$/, "")}: install writes it on the chain's database only`
      : line.endsWith(": only in B")
        ? `reference: ${line.replace(/: only in B$/, "")}: install writes it on the baseline's database only`
        : `reference: ${line}: install writes it differently on the two databases`,
  );
  const counts = [...new Set([...Object.keys(a.counts), ...Object.keys(b.counts)])]
    .sort()
    .filter((table) => a.counts[table] !== b.counts[table])
    .map(
      (table) =>
        `rows: ${table} holds ${a.counts[table] ?? "no table"} after install on A and ${b.counts[table] ?? "no table"} on B`,
    );
  return [...lost, ...schemas, ...counts];
}
