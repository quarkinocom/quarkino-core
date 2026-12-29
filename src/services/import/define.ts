import { isDeclaredPermission } from "../authz/catalog.js";
import {
  EXPORT_COLUMN_TYPES,
  type ExportColumn,
  type ExporterDefinition,
} from "../export/types.js";
import { TRACKED_MODELS_WITHOUT_ID } from "./ledger.js";
import { toImportColumn, type ImportColumn, type ImporterDefinition } from "./types.js";

/**
 * The importer factory (M42 T42.2a AC5) — `defineExporter`'s twin.
 *
 * Every guard throws at MODULE LOAD, for the reason the export side gives and
 * one more: an importer WRITES production data from a file a human uploaded. A
 * malformed one must stop the process starting rather than reach an operator as
 * a half-applied catalogue.
 */

const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/** A definition plus the columns it inherited, which is what the engine uses. */
export interface ResolvedImporter extends ImporterDefinition {
  columns: readonly ImportColumn[];
  /** The columns actually written — everything not marked read-only. */
  writableColumns: readonly ImportColumn[];
  /** The declared parameter keys, defaulted to none. See {@link ImporterDefinition.columnParams}. */
  columnParams: readonly string[];
  /**
   * Columns this caller may not write, because each needs a permission they do
   * not hold (#758). Empty on the definition itself; `withholdColumns` fills
   * it per caller. Kept rather than dropped so the parser can REFUSE a file
   * that carries one — dropped, the header would read as an unknown column and
   * be ignored, and the operator would believe their costs had been imported.
   */
  withheldColumns?: readonly ImportColumn[];
}

/**
 * The exporter's columns as the import sees them, refusing what cannot be written.
 *
 * Run twice against the same definition: once at BOOT over the static columns,
 * and once per request over the static columns plus whatever
 * `dynamicColumns` produced (T57.4a). It is one function because it is one
 * question — a column that arrives late is a column whose EXISTENCE is late,
 * not one whose rules are looser, which is the same sentence `export/types.ts`
 * writes about the dynamic set on the way out.
 *
 * A violation here throws rather than returning a refusal, in both callers. At
 * boot that stops the process; at request time it is a 500, which is right — a
 * dynamic column with no home to write to is a mistake in the definition, and
 * charging it to the operator as a 400 would tell them to fix their file.
 */
export function importColumnsFrom(
  def: ImporterDefinition,
  exportColumns: readonly ExportColumn[],
): readonly ImportColumn[] {
  const readOnly = new Set(def.readOnly);

  // A computed export column has no stored home to write back to. Forcing the
  // author to mark it is what stops an import quietly accepting a lifetime
  // order total and dropping it on the floor — which would pass every test that
  // checks the columns agree, and would still lose the operator's edit.
  for (const column of exportColumns) {
    if (column.computed && !readOnly.has(column.key)) {
      throw new Error(
        `Importer "${def.key}" must mark the column "${column.key}" read-only: the exporter ` +
          `computes it (${column.computed}) and there is nothing to write it back to. An ` +
          "importer that accepts a value it cannot store loses the operator's edit in silence.",
      );
    }
    // Belt to the exporter's braces, and the guard AC5 names by itself: a
    // column reaching here without a declared type would be coerced by
    // `coerce.ts`'s default branch into a refusal at RUN time, per row, which
    // is a developer's mistake charged to an operator.
    if (!EXPORT_COLUMN_TYPES.includes(column.type)) {
      throw new Error(
        `Importer "${def.key}" inherits the column "${column.key}" with an unknown type ` +
          `"${column.type}".`,
      );
    }
  }

  return exportColumns.map((column) => toImportColumn(column, readOnly.has(column.key)));
}

/**
 * Validate one importer definition and resolve its columns from the exporter.
 *
 * `exporter` is the definition it pairs with, passed by whoever defines the
 * importer: its module holds both. The kernel keeps no list of every exporter
 * to find it in (M76 D76.4), and whether an importer is well formed does not
 * depend on which modules run. The composition then checks that the pair is
 * enabled together.
 */
export function defineImporter(
  def: ImporterDefinition,
  exporter: ExporterDefinition,
): ResolvedImporter {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Importer key must be dotted snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) {
    throw new Error(`Importer "${def.key}" needs a label.`);
  }

  // A WRITE permission, checked against M33's catalog — never the coarse
  // capability enum, on `defineExporter`'s precedent. A permission the catalog
  // lacks is an importer nobody can ever run, and nobody notices until the day
  // it is needed.
  if (!isDeclaredPermission(def.permission)) {
    throw new Error(
      `Importer "${def.key}" declares a permission that is not in the catalog: ` +
        `"${def.permission}". Add the resource to services/authz/catalog.ts, or fix the spelling.`,
    );
  }

  // The pairing. Throws by name for an exporter that does not exist, which is
  // the whole of AC1: there is no second column list to disagree with, so the
  // only thing that can be wrong is the name of the one list.
  if (exporter && exporter.key !== def.exporterKey) {
    throw new Error(
      `Importer "${def.key}" names the exporter "${def.exporterKey}" and was given ` +
        `"${exporter.key}".`,
    );
  }
  if (!exporter) {
    throw new Error(
      `Importer "${def.key}" pairs with the exporter "${def.exporterKey}", and was given ` +
        "none. An importer derives its columns from its exporter (T42.2a AC1): pass the " +
        "exporter's definition with it.",
    );
  }

  const exportColumnKeys = new Set(exporter.columns.map((column) => column.key));
  const readOnly = new Set(def.readOnly);
  for (const key of def.optional ?? []) {
    if (!exportColumnKeys.has(key) || readOnly.has(key)) {
      throw new Error(
        `Importer "${def.key}" calls "${key}" optional, which is not a writable column of its exporter.`,
      );
    }
  }

  for (const key of readOnly) {
    if (!exportColumnKeys.has(key)) {
      throw new Error(
        `Importer "${def.key}" marks "${key}" read-only, but the exporter ` +
          `"${def.exporterKey}" has no such column. Either the exporter dropped it — in which ` +
          "case this entry is stale — or the name is misspelled.",
      );
    }
  }

  const columns = importColumnsFrom(def, exporter.columns);

  // 🔒 The parameters that decide the column set, checked against the
  // exporter's OWN `filterSchema` (T57.4a). A key the exporter does not
  // declare would be an unvalidated input on the one endpoint that writes
  // production data from an uploaded file, so it is refused at boot rather
  // than filtered out at request time — filtering leaves the author believing
  // the parameter works.
  const filterProperties = exporter.filterSchema.properties ?? {};
  for (const key of def.columnParams ?? []) {
    if (!filterProperties[key]) {
      throw new Error(
        `Importer "${def.key}" declares the column parameter "${key}", which the exporter ` +
          `"${def.exporterKey}" does not declare as a filter. An importer's parameters are a ` +
          "narrowing of its exporter's filters, so there is one declared type for each and no " +
          "second schema to disagree with.",
      );
    }
  }

  if (def.match.columns.length === 0) {
    throw new Error(
      `Importer "${def.key}" must declare at least one match column — the match rule is what ` +
        "makes a re-upload idempotent (T42.2c AC3), and an importer without one creates a " +
        "duplicate every time the same file is applied twice.",
    );
  }
  for (const key of def.match.columns) {
    // A match column an operator could have withheld would leave their file
    // unable to name any record, and every row would create one.
    if (exporter.columns.find((column) => column.key === key)?.permission !== undefined) {
      throw new Error(
        `Importer "${def.key}" matches on "${key}", which the exporter gates on a permission of ` +
          "its own. An operator without it could not name a record, and every row would create one.",
      );
    }
    if (!exportColumnKeys.has(key)) {
      throw new Error(
        `Importer "${def.key}" matches on "${key}", which is not one of the exporter's columns. ` +
          "A match rule naming a column the file does not carry can never match anything, so " +
          "every row would create a new record.",
      );
    }
  }

  // Whether its model carries a history the engine can capture is asked where
  // the units are composed (`assertImporterGoverned`, M76 D76.4).

  if (columns.every((column) => column.readOnly)) {
    throw new Error(
      `Importer "${def.key}" marks every column read-only, so applying a file could not ` +
        "change anything.",
    );
  }

  return Object.freeze({
    ...def,
    columns: Object.freeze(columns),
    writableColumns: Object.freeze(columns.filter((column) => !column.readOnly)),
    columnParams: Object.freeze([...(def.columnParams ?? [])]),
  });
}

/**
 * 🔒 A tracked model the engine cannot read back by `id` would produce NO
 * history and no error — the quietest possible failure, on models chosen for
 * tracking precisely because quiet changes are what hurt. Refused at boot.
 *
 * Asked where the units are composed, of the models every unit the process
 * knows tracks (M76 D76.4): `defineImporter` runs as the definition loads,
 * before a module's models are known.
 */
export function assertImporterGoverned(
  def: Pick<ImporterDefinition, "key" | "model">,
  tracked: (model: string) => boolean,
): void {
  if (tracked(def.model) && TRACKED_MODELS_WITHOUT_ID.has(def.model)) {
    throw new Error(
      `Importer "${def.key}" writes "${def.model}", which carries a change history but has no ` +
        "`id` column for the engine to read it back by. Its history would be silently missing. " +
        "Give the engine a way to address the row, or remove the model from " +
        "services/history/registry.ts if it should not be tracked.",
    );
  }
}
