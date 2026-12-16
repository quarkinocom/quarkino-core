import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DeclaredSite, DeclaredSource } from "./declared.js";
import type { ScanResult, ThrowSite } from "./scan.js";

/**
 * The list of error keys, built from the scan, the declared sites and the
 * default-key table, and the reasons it cannot be built (M80 T80.6).
 */

export interface ErrorKeyRow {
  readonly key: string;
  /** The unit that owns the key's namespace: `kernel`, or a module's id. */
  readonly unit: string;
  readonly statuses: readonly number[];
  readonly codes: readonly string[];
}

export interface BuildInput {
  readonly repo: string;
  readonly scan: ScanResult;
  readonly declared: readonly DeclaredSite[];
  /** code → the key an error of that code answers with when it names none. */
  readonly defaults: Readonly<Record<string, string>>;
  readonly defaultNamespace: string;
  /** Keys the error handler answers with on its own account, and what with. */
  readonly handler: ReadonlyArray<{ key: string; status: number; code: string }>;
  /** Every key with an English message. */
  readonly registered: ReadonlySet<string>;
  /** namespace → owning unit. */
  readonly owners: ReadonlyMap<string, string>;
  /**
   * What the author of a site the scan cannot read is told to do. The core's
   * answer where absent; a module outside the core has no `declared.ts`.
   */
  readonly unreadableAdvice?: string;
}

export interface BuildResult {
  readonly rows: readonly ErrorKeyRow[];
  readonly problems: readonly string[];
}

const KEY = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/;

function filesUnder(repo: string, path: string): string[] {
  const full = resolve(repo, path);
  if (!existsSync(full)) return [];
  if (statSync(full).isFile()) return [full];
  const out: string[] = [];
  for (const entry of readdirSync(full, { withFileTypes: true })) {
    const at = join(full, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(repo, at));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(at);
  }
  return out;
}

/** The keys one declared source stands for, or why it stands for none. */
export function keysOfSource(
  source: DeclaredSource,
  input: Pick<BuildInput, "repo" | "registered">,
): { keys: string[]; problem?: string } {
  if ("keys" in source) return { keys: [...source.keys] };
  if ("prefix" in source) {
    const keys = [...input.registered].filter((key) => key.startsWith(source.prefix)).sort();
    return keys.length > 0
      ? { keys }
      : { keys, problem: `no registered message starts with "${source.prefix}"` };
  }
  const files = source.under.flatMap((path) => filesUnder(input.repo, path));
  if (files.length === 0) return { keys: [], problem: `nothing under ${source.under.join(", ")}` };
  const form = new RegExp(`\\b${source.property}\\s*:\\s*"([^"]+)"`, "g");
  const keys = new Set<string>();
  for (const file of files) {
    for (const match of readFileSync(file, "utf8").matchAll(form)) {
      if (match[1]) keys.add(match[1]);
    }
  }
  return keys.size > 0
    ? { keys: [...keys].sort() }
    : {
        keys: [],
        problem: `no \`${source.property}: "…"\` is written under ${source.under.join(", ")}`,
      };
}

const where = (site: ThrowSite): string => `${site.file}:${site.line}`;

export function buildErrorKeys(input: BuildInput): BuildResult {
  const problems: string[] = [];
  const found = new Map<string, { statuses: Set<number>; codes: Set<string>; first: string }>();
  const add = (key: string, status: number, code: string, at: string): void => {
    const row = found.get(key) ?? { statuses: new Set(), codes: new Set(), first: at };
    row.statuses.add(status);
    row.codes.add(code);
    found.set(key, row);
  };

  // What a site that names no key answers with: its class's default.
  const defaulted = new Set<string>();
  for (const site of input.scan.sites) {
    if ((site.keys && site.keys.length === 0) || site.mayDefault) {
      defaulted.add(`${site.status}\u0000${site.code}`);
    }
    for (const key of site.keys ?? []) add(key, site.status, site.code, where(site));
  }
  for (const pair of defaulted) {
    const [status, code] = pair.split("\u0000") as [string, string];
    const key = input.defaults[code];
    if (key) add(key, Number(status), code, "src/i18n/error-keys.ts");
    else problems.push(`the code ${code} has no default key in src/i18n/error-keys.ts`);
  }
  for (const row of input.handler) add(row.key, row.status, row.code, "the error handler");

  // The sites the scan could not read, against the ones declared.
  const unread = input.scan.sites.filter((site) => site.keys === null);
  const used = new Set<DeclaredSite>();
  for (const site of unread) {
    const entry = input.declared.find(
      (declared) => declared.file === site.file && declared.expression === site.expression,
    );
    if (!entry) {
      problems.push(
        `${where(site)}: the key of this ${site.className} is \`${site.expression}\`, which the ` +
          `scan cannot read. ${input.unreadableAdvice ?? "Pass a literal, or name the site in scripts/error-keys/declared.ts."}`,
      );
      continue;
    }
    used.add(entry);
    for (const source of entry.from) {
      const { keys, problem } = keysOfSource(source, input);
      if (problem) problems.push(`${entry.file} (\`${entry.expression}\`), declared: ${problem}.`);
      for (const key of keys) add(key, site.status, site.code, `${where(site)} (declared)`);
    }
  }
  for (const entry of input.declared) {
    if (!used.has(entry)) {
      problems.push(
        `scripts/error-keys/declared.ts names \`${entry.expression}\` in ${entry.file}, and the ` +
          "scan finds no unreadable key there. Remove the entry: the scan reads that site now, " +
          "or the site is gone.",
      );
    }
  }

  const rows: ErrorKeyRow[] = [];
  for (const [key, row] of found) {
    const namespace = key.includes(".") ? key.slice(0, key.indexOf(".")) : key;
    const isDefault = namespace === input.defaultNamespace;
    if (!KEY.test(key)) {
      problems.push(`${row.first}: "${key}" is not a key (domain.reason); it is thrown as one.`);
      continue;
    }
    if (isDefault && !Object.values(input.defaults).includes(key)) {
      problems.push(
        `${row.first}: "${key}" is in the \`${input.defaultNamespace}.\` namespace, which is ` +
          "reserved for the default keys in src/i18n/error-keys.ts.",
      );
      continue;
    }
    if (!isDefault && !input.registered.has(key)) {
      problems.push(
        `${row.first}: "${key}" has no message. A client is answered with the throw's English ` +
          "default in every language; register the key in its unit's catalogue.",
      );
      continue;
    }
    const unit = isDefault ? "kernel" : input.owners.get(namespace);
    if (!unit) {
      problems.push(`${row.first}: no unit owns the namespace of "${key}".`);
      continue;
    }
    rows.push({
      key,
      unit,
      statuses: [...row.statuses].sort((a, b) => a - b),
      codes: [...row.codes].sort(),
    });
  }
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { rows, problems: [...new Set(problems)].sort() };
}

export function renderJson(rows: readonly ErrorKeyRow[]): string {
  return `${JSON.stringify({ keys: rows }, null, 2)}\n`;
}

/** The keys alone, for the running app: the OpenAPI document publishes them. */
export function renderModule(rows: readonly ErrorKeyRow[]): string {
  return [
    "// Generated by `npm run gen:error-keys`. Do not edit: change the throw site and regenerate.",
    "",
    "/** Every key an error response can carry in `error.key` (M80 T80.6). */",
    "export const ERROR_KEYS: readonly string[] = [",
    ...rows.map((row) => `  ${JSON.stringify(row.key)},`),
    "];",
    "",
  ].join("\n");
}

export function renderMarkdown(rows: readonly ErrorKeyRow[]): string {
  const units = [...new Set(rows.map((row) => row.unit))].sort((a, b) =>
    a === "kernel" ? -1 : b === "kernel" ? 1 : a.localeCompare(b),
  );
  const lines = [
    "# Error keys",
    "",
    "<!-- Generated by `npm run gen:error-keys`. Do not edit. -->",
    "",
    "Every key an error response can carry in `error.key`, with the status and the `error.code` it",
    "arrives with, by the unit that owns it. `error.code` says what kind of refusal a response is;",
    "`error.key` says which one, and is the same in every language. A key is part of the API",
    "contract: one that is removed or renamed is a breaking change (`docs/api-versioning.md`).",
    "",
    `${rows.length} keys.`,
    "",
  ];
  for (const unit of units) {
    const own = rows.filter((row) => row.unit === unit);
    lines.push(`## ${unit} (${own.length})`, "", "| Key | Status | Code |", "| --- | --- | --- |");
    for (const row of own) {
      lines.push(
        `| \`${row.key}\` | ${row.statuses.join(", ")} | ${row.codes.map((code) => `\`${code}\``).join(", ")} |`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
