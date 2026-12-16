import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { crossCheck, parseAppendixSection, type AppendixRow } from "./inventory.js";

/**
 * Prints D-003's appendix, and exits non-zero when a section does not hold
 * to itself (M71 T71.1): a row listed twice, or one that names no
 * destination.
 *
 *     npm run data:inventory
 *
 * Both sections are frozen records: the seed's steps since the seed was
 * retired (M71 T71.11), the migration statements since the squash replaced
 * the chain with a baseline that writes no rows (M73 T73.6). The same checks
 * run in the suite (`test/unit/data-lifecycle-inventory.test.ts`), with the
 * counts each section is held to.
 */
const REPO = resolve(import.meta.dirname, "../..");
const ADR = "docs/decisions/D-003-data-lifecycle.md";

function tally(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([value, count]) => `${count} ${value}`)
    .join(", ");
}

/** One row per id, each naming where it went. */
function frozen(noun: string, rows: readonly AppendixRow[], why: string): boolean {
  const { repeated } = crossCheck([...new Set(rows.map((row) => row.id))], rows);
  const nowhere = rows.filter((row) => !(row.cells.at(-1) ?? "").trim());
  console.log(`${noun}: ${rows.length} in the appendix, frozen (${why})`);
  console.log(`  by layer: ${tally(rows.flatMap((row) => row.layers))}`);
  for (const id of repeated) console.log(`  ✖ in the appendix twice: ${id}`);
  for (const row of nowhere) console.log(`  ✖ names no destination: ${row.id}`);
  return rows.length > 0 && repeated.length + nowhere.length === 0;
}

const document = readFileSync(resolve(REPO, ADR), "utf8");
const seedAgrees = frozen(
  "Seed steps",
  parseAppendixSection(document, "### A. Seed steps"),
  "the seed is retired",
);
const statementsAgree = frozen(
  "Migration statements",
  parseAppendixSection(document, "### B. Migration statements"),
  "the squash replaced the chain",
);

if (!seedAgrees || !statementsAgree) {
  console.error(`\n${ADR}: a frozen section lists a row twice, names no destination, or is empty.`);
  process.exit(1);
}
console.log(`\n${ADR}: both sections hold to themselves.`);
