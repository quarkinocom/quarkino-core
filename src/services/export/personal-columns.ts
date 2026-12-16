import { classificationOf, type PersonalDataEntry } from "../privacy/personal-data.js";
import type { ExportColumn, ExportColumnSource } from "./types.js";

/**
 * Is this column data about a person? Asked of `personal-data.ts`, never of an
 * exporter (M42 T42.1d, and the ground that moved under this milestone).
 *
 * ## Why the answer is derived rather than declared
 *
 * The right of access, the right to erasure and now the right to take a CSV
 * away all ask the SAME question of the same column. Asked three times, the
 * three answers drift — a column erased but still exported is a subject's data
 * leaving the building through the one door nobody was watching. So it is
 * asked once, of the map that already answers it for every model in the schema
 * and that fails closed when a model has not answered.
 *
 * The rule, already settled for provider egress and applied here unchanged:
 * **if a column is person data for erasure, it is person data for export.**
 *
 * ## What an erasure disposition tells us about a column
 *
 * `personal-data.ts` answers per MODEL and, for two of its four dispositions,
 * per column. Reading it for this question is a small translation, and each
 * branch below is a decision rather than a mapping:
 *
 * - **`scrub` / `detach`** — the row survives and the listed `columns` (plus
 *   the `replace` keys, which are the NOT NULL ones that could not be nulled)
 *   are what identify the person. Those, exactly, are the personal columns.
 *   Everything else on the row survived an erasure untouched, which is the
 *   same statement as "it does not identify anybody".
 *
 * - **`delete` / `retain`** — neither enumerates anything. One takes the whole
 *   row and the other takes none of it, and neither says which FIELDS were the
 *   person. So the map's own `personalColumns` is read when the model declares
 *   one, and every column is personal when it does not.
 *
 *   That default is fail-closed and it is the right way round. For `Address`
 *   it is simply true — the whole row is somebody's home. For `Order` it would
 *   gate the entire finance export behind the personal capability until
 *   somebody writes the list, which costs an operator a conversation; the
 *   opposite default would put a customer's name and address in a
 *   reconciliation spreadsheet and tell nobody.
 *
 * A model classified `holds: "none"` has no personal columns, and that
 * classification is itself defended — `personal-data.ts` requires an argument
 * from any model that trips its schema heuristic.
 */

/** Every column of the model is about the person, so there is no list to give. */
const ALL_COLUMNS = Symbol("every column of this model is personal");

type PersonalColumns = typeof ALL_COLUMNS | ReadonlySet<string>;

/**
 * How a model is classified: the composition's personal data where the code
 * runs, or the classification a composition checks its units against (M76
 * D76.4), which is read before any composition is installed.
 */
export type ClassifyModel = (model: string) => PersonalDataEntry | undefined;

/**
 * Keyed on the classification itself, not the model's name: a module's entry is
 * its declaration's own object, so two compositions that classify a model
 * differently cannot read each other's answer.
 */
const CACHE = new WeakMap<PersonalDataEntry, PersonalColumns>();

/**
 * Which of a model's columns are personal.
 *
 * Throws for a model the map does not know. That is the fail-closed half and
 * it is not defensive coding: `personal-data.test.ts` already refuses a schema
 * model that is absent from the map, so reaching this throw means an exporter
 * named a model that does not exist — a typo that would otherwise export
 * whatever it happened to match.
 */
export function personalColumnsOf(
  model: string,
  classify: ClassifyModel = classificationOf,
): PersonalColumns {
  const entry = classify(model);
  if (!entry) {
    throw new Error(
      `Export column names the model "${model}", which services/privacy/personal-data.ts ` +
        "does not classify. Either the model name is misspelled, or the model is new and " +
        "has not answered whether it holds data about a person.",
    );
  }

  const cached = CACHE.get(entry);
  if (cached) return cached;

  let columns: PersonalColumns;
  if (entry.holds === "none") {
    columns = new Set<string>();
  } else if (entry.erase === "scrub" || entry.erase === "detach") {
    columns = new Set<string>([...(entry.columns ?? []), ...Object.keys(entry.replace ?? {})]);
  } else if (entry.personalColumns) {
    // `delete` or `retain`, with the list the map was asked for explicitly.
    columns = new Set<string>(entry.personalColumns);
  } else {
    // `delete` or `retain` with no list — fail closed. See the note above.
    columns = ALL_COLUMNS;
  }
  CACHE.set(entry, columns);
  return columns;
}

/** Is this exact column of this exact model personal? */
export function isPersonalColumn(
  source: ExportColumnSource,
  classify: ClassifyModel = classificationOf,
): boolean {
  const columns = personalColumnsOf(source.model, classify);
  return columns === ALL_COLUMNS || columns.has(source.column);
}

/**
 * Is this export column personal?
 *
 * A computed column is not: an order COUNT is a fact about somebody's records
 * rather than a column of them, and gating it would mean an operator who may
 * not see names also may not see how many orders there were. A computed column
 * that genuinely carries an identifier is a definition mistake, and `define.ts`
 * refuses one by requiring every non-computed column to name its source.
 */
export function columnIsPersonal(
  column: ExportColumn,
  classify: ClassifyModel = classificationOf,
): boolean {
  return column.source ? isPersonalColumn(column.source, classify) : false;
}

/** The personal subset of a column set, in file order. */
export function personalColumns(columns: readonly ExportColumn[]): ExportColumn[] {
  return columns.filter((column) => columnIsPersonal(column));
}

/** The non-personal subset, which is what an ungated export gets. */
export function impersonalColumns(columns: readonly ExportColumn[]): ExportColumn[] {
  return columns.filter((column) => !columnIsPersonal(column));
}
