import { isAdminResource } from "../admin/admin-resources.js";
import { isDeclaredPermission } from "../authz/catalog.js";
import { classificationOf } from "../privacy/personal-data.js";
import { columnIsPersonal, personalColumnsOf, type ClassifyModel } from "./personal-columns.js";
import { EXPORT_COLUMN_TYPES, type ExportColumn, type ExporterDefinition } from "./types.js";

/**
 * The exporter factory (M42 T42.1a) — `defineReport`'s twin, and for the same
 * reason: every guard throws at boot. The ones that need nothing else throw as
 * the definition loads; the ones that read the data registries, where the units
 * are composed (`assertExporterGoverned`, M76 D76.4).
 *
 * An exporter is the largest disclosure this system can perform in one action.
 * A malformed one must stop the process starting, not reach an operator as a
 * 403 nobody can explain or — the case that matters — as a file containing
 * more than it should.
 *
 * The checks are ordered the way a mistake is likely to be made, so the first
 * failure names the thing the author actually got wrong.
 */

/** The same dotted snake_case shape the report, widget and event registries enforce. */
const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/** A file stem has to survive a `Content-Disposition` and a filesystem. */
const FILE_STEM_PATTERN = /^[a-z][a-z0-9-]*$/;

/**
 * Validate a column set — the static one at boot, a dynamic one when produced.
 *
 * Shared deliberately. A dynamic column is a column whose EXISTENCE is late,
 * not one whose rules are looser: if the two sets were checked differently,
 * "make it dynamic" would become the way to get a column past the source
 * requirement, which is the way past the personal-data gate.
 */
export function assertExportColumns(
  key: string,
  columns: readonly ExportColumn[],
  classify: ClassifyModel = classificationOf,
): void {
  assertColumnShapes(key, columns);
  assertColumnsClassified(key, columns, classify);
}

/**
 * Every source model is classified in personal data. Throws by name for one
 * that is not: the fail-closed edge, reached at boot rather than at the export.
 */
function assertColumnsClassified(
  key: string,
  columns: readonly ExportColumn[],
  classify: ClassifyModel,
): void {
  for (const column of columns) {
    if (column.source) personalColumnsOf(column.source.model, classify);
  }
}

/** The column rules that need no registry: keys, labels, types, sources, money. */
function assertColumnShapes(key: string, columns: readonly ExportColumn[]): void {
  const columnKeys = new Set<string>();
  for (const column of columns) {
    if (columnKeys.has(column.key)) {
      throw new Error(`Exporter "${key}" declares the column "${column.key}" twice.`);
    }
    columnKeys.add(column.key);
    if (!column.label.trim()) {
      throw new Error(
        `Exporter "${key}" column "${column.key}" needs a label — it is the header a ` +
          "human reads, and a file of keys is not an export anybody can use.",
      );
    }
    if (!EXPORT_COLUMN_TYPES.includes(column.type)) {
      throw new Error(
        `Exporter "${key}" column "${column.key}" has an unknown type: "${column.type}"`,
      );
    }
    // Exactly one of the two. A column with neither has not said where its
    // value comes from, which is also how a personal column would slip past
    // the gate — "no source" must never be the cheap way to avoid declaring one.
    const hasSource = column.source !== undefined;
    const hasComputed = (column.computed ?? "").trim().length > 0;
    if (hasSource === hasComputed) {
      throw new Error(
        `Exporter "${key}" column "${column.key}" must declare either source (the model ` +
          "and column it reads) or computed (what it is derived from), and not both. " +
          "Without a source, personal-data.ts cannot be asked whether this column is a person's.",
      );
    }
    if (column.source) {
      if (!column.source.column.trim()) {
        throw new Error(
          `Exporter "${key}" column "${column.key}" names a source model but no column.`,
        );
      }
    }
  }

  for (const column of columns) {
    // A column permission names a real one, checked where every exporter's own
    // permission is checked — a misspelled key would gate the column behind a
    // permission nobody can hold, and it would simply never appear.
    if (column.permission !== undefined && !isDeclaredPermission(column.permission)) {
      throw new Error(
        `Exporter "${key}" column "${column.key}" is gated on "${column.permission}", which ` +
          "is not a declared permission.",
      );
    }
  }

  for (const column of columns) {
    // A money figure without its currency is the export bug this codebase has
    // already paid for in its reports; the column names where the unit lives.
    if (column.type !== "money") continue;
    if (!column.currencyKey) {
      throw new Error(
        `Exporter "${key}" column "${column.key}" is money and must name its currencyKey.`,
      );
    }
    if (!columnKeys.has(column.currencyKey)) {
      throw new Error(
        `Exporter "${key}" column "${column.key}" names a currencyKey ` +
          `("${column.currencyKey}") that is not one of its columns.`,
      );
    }
    // Whoever may read the amount may read its currency. A currency gated more
    // tightly than its amount would hand one operator a figure in minor units
    // of nothing they are allowed to know — #686, delivered by the gate.
    const currency = columns.find((candidate) => candidate.key === column.currencyKey)!;
    if (currency.permission !== undefined && currency.permission !== column.permission) {
      throw new Error(
        `Exporter "${key}" column "${column.key}" is readable by more operators than its ` +
          `currency column "${currency.key}" — gate them on the same permission.`,
      );
    }
  }
}

/** Validate and freeze one exporter definition. */
export function defineExporter(def: ExporterDefinition): ExporterDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Exporter key must be dotted snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) {
    throw new Error(`Exporter "${def.key}" needs a label.`);
  }
  if (!FILE_STEM_PATTERN.test(def.fileStem)) {
    throw new Error(
      `Exporter "${def.key}" needs a lower-case, hyphenated fileStem: "${def.fileStem}"`,
    );
  }
  // A saved view can only drive the export of the screen it was saved on
  // (T57.8), so the resource an exporter names has to be a real one. Checked
  // at BOOT rather than at citation: a typo here would make every saved-view
  // export of this entity a refusal nobody could explain, and it would be
  // discovered by an operator rather than by a build.
  if (def.savedViewResource !== undefined && !isAdminResource(def.savedViewResource)) {
    throw new Error(
      `Exporter "${def.key}" names a savedViewResource that is not an admin resource: ` +
        `"${def.savedViewResource}". See services/admin/admin-resources.ts.`,
    );
  }
  // Checked against M33's CATALOG rather than the coarse capability enum, on
  // `defineReport`'s precedent. A permission the catalog lacks is an exporter
  // nobody can ever run — and one nobody notices until the day it is needed.
  if (!isDeclaredPermission(def.permission)) {
    throw new Error(
      `Exporter "${def.key}" declares a permission that is not in the catalog: ` +
        `"${def.permission}". Add the resource to services/authz/catalog.ts, or fix the spelling.`,
    );
  }
  if (!def.filterSchema || def.filterSchema.type !== "object" || !def.filterSchema.properties) {
    throw new Error(`Exporter "${def.key}" must declare a filterSchema object.`);
  }
  // The same rule reports have, for a sharper reason: an undeclared filter on
  // an EXPORT is a narrowing nobody validated, recorded on the job as the
  // explanation of a file that may not match it.
  if (def.filterSchema.additionalProperties !== false) {
    throw new Error(
      `Exporter "${def.key}" must declare filterSchema.additionalProperties: false — ` +
        "an undeclared filter cannot be validated, recorded or audited.",
    );
  }
  if (!isDeclaredPermission(def.scope.listPermission)) {
    throw new Error(
      `Exporter "${def.key}" scopes on a permission that is not in the catalog: ` +
        `"${def.scope.listPermission}"`,
    );
  }
  // Exactly one of the two. A definition that names neither has not said
  // whether an `:own` grant can be honoured, and one that names both is saying
  // two contradictory things about the same column. `defineReport` enforces the
  // identical pair for the identical reason.
  {
    const hasOwner = def.scope.owner !== undefined;
    const hasNote = (def.scope.ownerNote ?? "").trim().length > 0;
    if (hasOwner === hasNote) {
      throw new Error(
        `Exporter "${def.key}" must declare either scope.owner (the operator-owner column) ` +
          "or scope.ownerNote (why record ownership is not expressible here), and not both.",
      );
    }
  }
  if (!def.cursorField.trim()) {
    throw new Error(
      `Exporter "${def.key}" must name a cursorField — the engine pages on a keyset, and ` +
        "an export with no stable order silently repeats and drops rows between pages.",
    );
  }
  if (def.columns.length === 0) {
    throw new Error(`Exporter "${def.key}" must declare at least one column.`);
  }

  // What the columns' models are is checked where the units are composed
  // (`assertExporterGoverned`); their shape is the definition's own.
  assertColumnShapes(def.key, def.columns);

  if (def.personalColumnPermission && !isDeclaredPermission(def.personalColumnPermission)) {
    throw new Error(
      `Exporter "${def.key}" declares a personalColumnPermission that is not in the catalog: ` +
        `"${def.personalColumnPermission}"`,
    );
  }
  // The personal gate must not be reachable by a wildcard on the base
  // resource. `grantCovers` matches segment-wise, so a three-segment
  // permission is unreachable from a two-segment `users.*` — which is the
  // whole of D42.4's "never silently narrowed" and the `order_desk.discounts`
  // precedent. A two-segment personal permission would look correct and would
  // arrive with everything else in one careless grant.
  if (def.personalColumnPermission && def.personalColumnPermission.split(".").length < 3) {
    throw new Error(
      `Exporter "${def.key}" declares personalColumnPermission ` +
        `"${def.personalColumnPermission}", which has two segments and is therefore covered ` +
        "by a wildcard grant on its resource. Use a sub-resource — `users.personal.export` — " +
        "so the personal columns cannot arrive alongside the base export right.",
    );
  }

  return Object.freeze(def);
}

/** What an exporter is checked against where it is composed (M76 D76.4). */
export interface ExporterGovernance {
  /** Has the model answered which organisation owns its rows? */
  readonly scoped: (model: string) => boolean;
  /** How the model is classified in personal data, or undefined when it is not. */
  readonly classify: ClassifyModel;
}

/**
 * The exporter's rules that read the data registries: its model says which
 * organisation owns its rows, every column's model is classified in personal
 * data, and personal columns are unlocked by a permission of their own (D42.4).
 *
 * They run where the units are composed, against the models of every unit the
 * process knows (M76 D76.4). `defineExporter` runs as the definition loads, and
 * a module's models are known only once the units are composed: the kernel
 * keeps no list of them.
 */
export function assertExporterGoverned(
  def: ExporterDefinition,
  governance: ExporterGovernance,
): void {
  if (!governance.scoped(def.scope.model)) {
    throw new Error(
      `Exporter "${def.key}" scopes on the model "${def.scope.model}", which ` +
        "services/authz/scoped-tables.ts does not classify. Either the name is misspelled, or " +
        "the model has not answered which organisation owns its rows.",
    );
  }
  assertColumnsClassified(def.key, def.columns, governance.classify);

  // DERIVED, never declared — see `personal-columns.ts`. The definition has no
  // say in this, which is why the two lists cannot disagree: there is one list.
  const personal = def.columns.filter((column) => columnIsPersonal(column, governance.classify));
  if (personal.length > 0 && !def.personalColumnPermission) {
    throw new Error(
      `Exporter "${def.key}" carries columns that personal-data.ts classifies as a person's ` +
        `(${personal.map((c) => c.key).join(", ")}) and must name ` +
        "the personalColumnPermission that unlocks them (D42.4).",
    );
  }
  if (personal.length === 0 && def.personalColumnPermission) {
    throw new Error(
      `Exporter "${def.key}" names a personalColumnPermission but carries no personal columns.`,
    );
  }
}
