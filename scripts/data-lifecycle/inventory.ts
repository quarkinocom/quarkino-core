/**
 * D-003's appendix, and the SQL reading it was derived with (M71 T71.1).
 *
 * `docs/decisions/D-003-data-lifecycle.md` classified every seed step and
 * every migration statement that wrote rows into a layer, from lists derived
 * here and never typed: a list typed by reading is how a statement gets
 * skipped (`memory/measurement-cross-check.md`). Both sections are frozen
 * records now, held to themselves: the seed was retired in M71 T71.11, and the
 * squash replaced the chain with a baseline that writes no rows (M73 T73.6).
 */

/** D71.1's four layers, and `backfill`: a statement that only rewrote rows that already existed. */
export const LAYERS = ["reference", "bootstrap", "recipe", "fixture", "backfill"] as const;
export type Layer = (typeof LAYERS)[number];

export type StatementKind = "INSERT" | "UPDATE" | "DELETE" | "DO" | "WITH";

// ── SQL ──────────────────────────────────────────────────────────────────────

/**
 * A migration's statements, split on `;` where a `;` ends one: never inside a
 * comment, a quoted string or identifier, or a dollar-quoted body. Comments are
 * dropped, so a statement commented out is not a statement.
 */
export function splitSql(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let i = 0;
  while (i < sql.length) {
    const char = sql[i]!;
    const next = sql[i + 1];
    if (char === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (char === "'" || char === '"') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === char && sql[j + 1] === char) {
          j += 2;
          continue;
        }
        if (sql[j] === char) break;
        j += 1;
      }
      current += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (char === "$") {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end === -1 ? sql.length : end + tag.length;
        current += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (char === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += char;
    i += 1;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

const WRITES = /\b(INSERT|UPDATE|DELETE)\b/i;
const TARGET = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+("[^"]+"|[\w.]+)/i;

/**
 * The statements of one migration that write rows. A `DO` block or a `WITH`
 * counts when its body writes; string literals are blanked first, so a block
 * that only raises "move or delete them first" is not a delete.
 */
export function dataStatements(
  sql: string,
): Array<{ kind: StatementKind; table: string | null; text: string }> {
  const found: Array<{ kind: StatementKind; table: string | null; text: string }> = [];
  for (const statement of splitSql(sql)) {
    const text = statement.replace(/\s+/g, " ");
    const keyword = /^(\w+)/.exec(text)?.[1]?.toUpperCase();
    const bare = text.replace(/'(?:[^']|'')*'/g, "''");
    let kind: StatementKind | null = null;
    if (keyword === "INSERT" || keyword === "UPDATE" || keyword === "DELETE") kind = keyword;
    else if ((keyword === "DO" || keyword === "WITH") && WRITES.test(bare)) kind = keyword;
    if (!kind) continue;
    const table = TARGET.exec(bare)?.[1]?.replace(/"/g, "") ?? null;
    found.push({ kind, table, text });
  }
  return found;
}

// ── The appendix ─────────────────────────────────────────────────────────────

export interface AppendixRow {
  id: string;
  layers: string[];
  owner: string;
  /** Every cell after the id, as written. */
  cells: string[];
}

/** A markdown table row's cells; a `|` inside backticks is text, not a border. */
export function tableCells(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let code = false;
  for (const char of line.trim().replace(/^\||\|$/g, "")) {
    if (char === "`") code = !code;
    if (char === "|" && !code) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * The rows of one appendix section (`### A.` or `### B.` of D-003): every
 * table row whose first cell is a code span. The layer is the column headed
 * "Layer"; a row may name several, joined by `+`.
 */
export function parseAppendixSection(markdown: string, heading: string): AppendixRow[] {
  const start = markdown.indexOf(heading);
  if (start === -1) throw new Error(`D-003 has no "${heading}" section.`);
  const rest = markdown.slice(start + heading.length);
  const end = rest.search(/\n#{2,3} /);
  const section = end === -1 ? rest : rest.slice(0, end);
  const lines = section.split("\n").filter((line) => line.trim().startsWith("|"));
  const header = tableCells(lines[0] ?? "");
  const layerAt = header.indexOf("Layer");
  const ownerAt = header.indexOf("Owner");
  if (layerAt === -1 || ownerAt === -1) {
    throw new Error(`"${heading}" needs a Layer and an Owner column.`);
  }
  const rows: AppendixRow[] = [];
  for (const line of lines.slice(2)) {
    const cells = tableCells(line);
    const id = /^`([^`]+)`$/.exec(cells[0] ?? "")?.[1];
    if (!id) continue;
    rows.push({
      id,
      layers: (cells[layerAt] ?? "").split("+").map((layer) => layer.trim()),
      owner: cells[ownerAt] ?? "",
      cells: cells.slice(1),
    });
  }
  return rows;
}

export interface CrossCheck {
  missing: string[];
  extra: string[];
  repeated: string[];
}

/** What the appendix lacks, holds that the code does not, and holds twice. */
export function crossCheck(expected: readonly string[], rows: readonly AppendixRow[]): CrossCheck {
  const want = new Set(expected);
  const seen = new Map<string, number>();
  for (const row of rows) seen.set(row.id, (seen.get(row.id) ?? 0) + 1);
  return {
    missing: expected.filter((id) => !seen.has(id)),
    extra: [...seen.keys()].filter((id) => !want.has(id)),
    repeated: [...seen].filter(([, count]) => count > 1).map(([id]) => id),
  };
}
