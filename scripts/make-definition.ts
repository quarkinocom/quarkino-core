import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";
import { isDeclaredPermission } from "../src/services/authz/catalog.js";
import { tableScope } from "../src/services/authz/scoped-tables.js";
import { installProcessComposition } from "../src/modules/composed.js";
import { firstPartyComposition } from "../src/modules/first-party-units.js";
import { getExporter } from "../src/services/export/registry.js";
import type { ExporterDefinition } from "../src/services/export/types.js";

/**
 * Scaffold an exporter or an importer definition (M57 T57.11, #374).
 *
 * ## What this is for, and it is not typing speed
 *
 * There are seven exporters and four importers. The eighth will be written by
 * copying whichever file happens to be open, which is how a guard's REASON gets
 * left behind while its shape travels — a `computed:` column copied without the
 * sentence saying that `defineImporter` refuses a writable one, an `ownerNote`
 * copied from a model that genuinely has no owner onto one that does.
 *
 * So the template carries the reasons, and this script refuses everything the
 * boot guards would refuse — at generation time, where the author is still
 * holding the question, rather than at process start.
 *
 * ## It does NOT edit the module's `back-office.ts`, and that is deliberate
 *
 * It prints the two lines to add: a definition is contributed by the manifest
 * of the module owning its data (M72 T72.2), and the kernel's registries list
 * none (M76 D76.4). Editing a manifest from a script is how two parallel lanes
 * conflict in a file neither of them read.
 *
 * ## Usage
 *
 *   npm run make:exporter -- <area.name> --model <PrismaModel> [--permission p]
 *                            [--list-permission p] [--owner-column c] [--out dir]
 *   npm run make:importer -- <area.name> [--exporter <area.name>] [--permission p] [--out dir]
 *
 * `--out` is a test seam. Left off, the file lands at the conventional path.
 */

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The same pattern `define.ts` enforces at boot, so the refusal matches. */
const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

class ScaffoldError extends Error {}

interface Options {
  key: string;
  flags: Map<string, string>;
}

function parseArgs(argv: readonly string[]): { kind: "exporter" | "importer" } & Options {
  const [kind, key, ...rest] = argv;
  if (kind !== "exporter" && kind !== "importer") {
    throw new ScaffoldError(`Unknown kind "${kind ?? ""}" — expected "exporter" or "importer".`);
  }
  if (!key || key.startsWith("--")) {
    throw new ScaffoldError(
      `Give the definition a key, e.g. \`npm run make:${kind} -- shop.items\`.`,
    );
  }
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (!flag?.startsWith("--") || value === undefined) {
      throw new ScaffoldError(`Options come in pairs: \`${flag ?? ""}\` has no value.`);
    }
    flags.set(flag.slice(2), value);
  }
  return { kind, key, flags };
}

/** `catalog.prices` → `prices`; the half a permission and a file stem derive from. */
function nameOf(key: string): string {
  return key.slice(key.lastIndexOf(".") + 1);
}

/** `catalog.prices` → `pricesExport`. */
function symbolOf(key: string, suffix: string): string {
  const parts = nameOf(key).split("_");
  return (
    parts[0] +
    parts
      .slice(1)
      .map((part) => part[0]!.toUpperCase() + part.slice(1))
      .join("") +
    suffix
  );
}

/** `catalog.prices` → `Prices`. */
function titleOf(key: string): string {
  return nameOf(key)
    .split("_")
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

/** A `.js` specifier from the output directory to a file under `src/`. */
function importFrom(outDir: string, target: string): string {
  const path = relative(outDir, join(REPO_ROOT, target)).replaceAll("\\", "/");
  return (path.startsWith(".") ? path : `./${path}`).replace(/\.ts$/, ".js");
}

/**
 * Refuse a permission the catalogue does not declare.
 *
 * The same check `defineExporter` makes at module load. Doing it here as well
 * is not redundant: at boot the failure is a process that will not start, with
 * the author long gone; here it is a sentence naming the file to edit while
 * they are still deciding what the permission should be called.
 */
function requirePermission(permission: string, what: string): string {
  if (!isDeclaredPermission(permission)) {
    throw new ScaffoldError(
      `${what} "${permission}" is not in the catalogue. Add the resource to ` +
        `src/services/authz/catalog.ts first — a definition declaring a permission no ` +
        `capability expands to is a gate nobody can pass, which looks identical to one ` +
        `that works until somebody needs to pass it.`,
    );
  }
  return permission;
}

function exporterFile(options: Options, outDir: string): string {
  const { key, flags } = options;
  const model = flags.get("model");
  if (!model) {
    throw new ScaffoldError(
      "An exporter needs `--model <PrismaModel>`: it decides the scope, and only the author " +
        "knows what is being exported.",
    );
  }
  if (!(model in tableScope())) {
    throw new ScaffoldError(
      `"${model}" is not in src/services/authz/scoped-tables.ts. Every model this codebase ` +
        `reads is classified there — add it with its reason before exporting it.`,
    );
  }
  const permission = requirePermission(
    flags.get("permission") ?? `${nameOf(key)}.export`,
    "The export permission",
  );
  const listPermission = requirePermission(
    flags.get("list-permission") ?? `${nameOf(key)}.list`,
    "The list permission",
  );
  const ownerColumn = flags.get("owner-column");
  const delegate = model[0]!.toLowerCase() + model.slice(1);

  // `ownerColumn` XOR `ownerNote` — `defineExporter` refuses both and neither,
  // because "this model has no owner" and "nobody filled it in" are the same
  // shape of silence and must not be.
  const owner = ownerColumn
    ? `ownerColumn: ${JSON.stringify(ownerColumn)},`
    : `ownerNote:\n      "TODO: say why this model has no owner column, or pass --owner-column. " +\n      "An \`:own\` grant narrows by this and there is no default that is safe to guess.",`;

  return `import { prisma } from "${importFrom(outDir, "src/database/prisma.ts")}";
import { defineExporter } from "${importFrom(outDir, "src/services/export/define.ts")}";
import type { ExportRow } from "${importFrom(outDir, "src/services/export/types.ts")}";

/**
 * The ${titleOf(key).toLowerCase()} export (TODO: milestone, issue).
 *
 * TODO: say what an operator does with this file, and what they cannot.
 *
 * ## Every column is SOURCED or COMPUTED, never both and never neither
 *
 * A \`source\` names the model and column the value comes from, which is what
 * lets an importer write it back. A \`computed\` column carries the reason it
 * has no stored home — a running total, a derived kind — and \`defineImporter\`
 * REFUSES at module load any importer that leaves one writable. Marking a
 * column computed is therefore a guard rather than a note.
 *
 * ## The scope is RECEIVED, not resolved here
 *
 * The engine resolves it once through \`scopedQuery\` on the list permission and
 * hands this definition the \`where\` fragment on \`context.scope\`. A definition
 * that built its own would be a second source of truth for the same narrowing,
 * and \`gate.test.ts\` refuses one.
 */
export const ${symbolOf(key, "Export")} = defineExporter({
  key: ${JSON.stringify(key)},
  label: ${JSON.stringify(titleOf(key))},
  description: "TODO: what the file contains, in a sentence an operator reads before running it.",
  permission: ${JSON.stringify(permission)},
  fileStem: ${JSON.stringify(nameOf(key).replaceAll("_", "-"))},
  filterSchema: {
    type: "object",
    // Never true. An unknown filter key is refused rather than ignored, so a
    // typo narrows nothing silently.
    additionalProperties: false,
    properties: {},
  },
  scope: {
    model: ${JSON.stringify(model)},
    listPermission: ${JSON.stringify(listPermission)},
    ${owner}
  },
  columns: [
    {
      key: "reference",
      label: "Reference",
      type: "text",
      source: { model: ${JSON.stringify(model)}, column: "id" },
    },
  ],
  // Keyset, never offset: an \`OFFSET 900000\` re-walks nine hundred thousand
  // rows the database has already returned.
  cursorField: "id",

  count: (context) => prisma.${delegate}.count({ where: { ...context.scope.where } }),

  page: async (context, after) => {
    const rows = await prisma.${delegate}.findMany({
      where: { ...context.scope.where },
      orderBy: { id: "asc" },
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
    });

    const out: ExportRow[] = rows.map((record) => ({ reference: record.id }));

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});
`;
}

/**
 * The file and the name an exporter is exported under, among the core's
 * definitions: an importer is defined with its exporter (M76 D76.4), so the
 * file it writes imports it.
 */
async function exporterSource(
  exporter: ExporterDefinition,
): Promise<{ symbol: string; file: string }> {
  const dir = "src/services/export/definitions";
  for (const name of readdirSync(join(REPO_ROOT, dir)).filter((f) => f.endsWith(".export.ts"))) {
    const exported = (await import(join(REPO_ROOT, dir, name))) as Record<string, unknown>;
    const symbol = Object.keys(exported).find((key) => exported[key] === exporter);
    if (symbol) return { symbol, file: `${dir}/${name}` };
  }
  throw new ScaffoldError(
    `The exporter "${exporter.key}" is not defined under src/services/export/definitions/, so ` +
      "this script cannot import it into the importer. Write the importer by hand, passing the " +
      "exporter's definition to `defineImporter`.",
  );
}

async function importerFile(options: Options, outDir: string): Promise<string> {
  const { key, flags } = options;
  const exporterKey = flags.get("exporter") ?? key;
  const exporter = getExporter(exporterKey);
  if (!exporter) {
    throw new ScaffoldError(
      `No exporter "${exporterKey}" is composed. An importer DERIVES its columns from its ` +
        `exporter — write and contribute the exporter first, or pass --exporter <key>.`,
    );
  }
  const source = await exporterSource(exporter);
  const permission = requirePermission(
    flags.get("permission") ?? `${nameOf(key)}.edit`,
    "The import permission",
  );

  // Every `computed` column of the paired exporter, marked read-only for the
  // author. `defineImporter` refuses the definition otherwise, and working that
  // list out by hand is exactly the step a copy-paste skips.
  const computed = exporter.columns.filter((column) => column.computed).map((column) => column.key);
  const writable = exporter.columns.filter((column) => !column.computed);
  const matchColumn = writable[0]?.key ?? exporter.columns[0]!.key;
  const readOnly = [...new Set([matchColumn, ...computed])];
  const backticked = computed.map((column) => `\`${column}\``).join(", ");
  // The model the paired exporter reads. Better than a TODO, and right often
  // enough that a wrong one is obvious rather than invisible.
  const model = exporter.scope.model;
  const computedNote =
    computed.length > 0
      ? `${backticked} ${computed.length === 1 ? "is a" : "are"} \`computed\` column${computed.length === 1 ? "" : "s"}: they have no stored home to\n * write back to, and \`defineImporter\` refuses at module load an importer that\n * leaves one writable.`
      : "That exporter declares no computed columns today. Anything added here is a\n * column this importer matches ON rather than updates.";

  return `import { ${source.symbol} } from "${importFrom(outDir, source.file)}";
import { defineImporter } from "${importFrom(outDir, "src/services/import/define.ts")}";
import type {
  ImportRunContext,
  ImportValue,
  MatchResult,
} from "${importFrom(outDir, "src/services/import/types.ts")}";

/**
 * The ${titleOf(key).toLowerCase()} importer (TODO: milestone, issue).
 *
 * ## Its columns are the exporter's, and that is what makes the round trip provable
 *
 * Nothing here declares a column. \`exporterKey\` points at ${JSON.stringify(exporterKey)} and the
 * engine derives the set — same keys, same labels, same types, same order. There
 * is nothing to compare, because there is nothing to disagree.
 *
 * ## \`readOnly\` below is pre-filled from that exporter, and is not a suggestion
 *
 * ${computedNote}
 * \`${matchColumn}\` is the match column: treating an identity column as
 * writable would let a corrected spreadsheet RENAME records instead of updating
 * them, which looks like an update and is a move.
 */

/**
 * Find the record this row refers to.
 *
 * TODO: the three cases are the point. \`out_of_scope\` is for a record that
 * EXISTS in another organisation — read UNSCOPED and then compare, because a
 * narrowed read answers "not found", and "not found" is what makes an importer
 * create a second copy of somebody else's record.
 */
async function findRecord(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<MatchResult> {
  void values;
  void context;
  return { kind: "none" };
}

export const ${symbolOf(key, "Import")} = defineImporter({
  key: ${JSON.stringify(key)},
  label: ${JSON.stringify(titleOf(key))},
  description: "TODO: what a file changes, and what identifies a row.",
  exporterKey: ${JSON.stringify(exporterKey)},
  // A WRITE permission, never the exporter's read one: being allowed to take a
  // file out is not being allowed to put one back.
  permission: ${JSON.stringify(permission)},
  model: ${JSON.stringify(model)},
  readOnly: ${JSON.stringify(readOnly)},
  match: { columns: [${JSON.stringify(matchColumn)}], find: findRecord },

  apply: async (values, existing, context) => {
    void values;
    void context;
    // TODO: return what it actually DID. \`skip\` is for a row that matched a
    // record already holding these values — which is what makes a re-upload of
    // an unmodified export report zero updates rather than rewriting every row.
    return { action: "skip", recordId: existing?.id ?? "", model: ${JSON.stringify(model)} };
  },
}, ${source.symbol});
`;
}

async function main(): Promise<void> {
  // An entry point that builds no app: it composes the first-party modules, so
  // the exporters it reads are theirs (M76 D76.4).
  installProcessComposition(firstPartyComposition());
  const options = parseArgs(process.argv.slice(2));
  if (!KEY_PATTERN.test(options.key)) {
    throw new ScaffoldError(
      `"${options.key}" is not a definition key. It must be dotted snake_case — ` +
        `${KEY_PATTERN.source} — e.g. "catalog.prices".`,
    );
  }

  const conventional =
    options.kind === "exporter"
      ? "src/services/export/definitions"
      : "src/services/import/definitions";
  const outDir = resolve(REPO_ROOT, options.flags.get("out") ?? conventional);
  const fileName = `${nameOf(options.key).replaceAll("_", "-")}.${options.kind === "exporter" ? "export" : "import"}.ts`;
  const target = join(outDir, fileName);

  // Refuse rather than overwrite. A scaffold that clobbers is a scaffold nobody
  // can run twice, and the second run is the one that happens by accident.
  if (existsSync(target)) {
    throw new ScaffoldError(
      `${relative(REPO_ROOT, target)} already exists — refusing to overwrite it.`,
    );
  }

  const contents =
    options.kind === "exporter"
      ? exporterFile(options, outDir)
      : await importerFile(options, outDir);
  // Formatted with the repo's own prettier config rather than by hand. AC6 asks
  // that the generated file pass `format:check` unchanged, and a template that
  // only happens to be formatted stops being so the first time a value in it
  // grows a character.
  const formatted = await format(contents, {
    ...((await resolveConfig(target)) ?? {}),
    filepath: target,
  });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(target, formatted, "utf8");

  const symbol = symbolOf(options.key, options.kind === "exporter" ? "Export" : "Import");
  const slot = options.kind === "exporter" ? "exporters" : "importers";
  console.log(`Wrote ${relative(REPO_ROOT, target)}`);
  console.log(
    "\nContribute it from the manifest of the module that owns its data: add these two lines " +
      "to src/modules/<module>/back-office.ts yourself. This script does not edit it, because " +
      "a manifest edited by a script is where two parallel lanes conflict:\n",
  );
  console.log(
    `  import { ${symbol} } from "${importFrom("src/modules/module", relative(REPO_ROOT, target))}";`,
  );
  console.log(`  ${symbol},   // inside \`${slot}\``);
}

try {
  await main();
} catch (error) {
  if (!(error instanceof ScaffoldError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
