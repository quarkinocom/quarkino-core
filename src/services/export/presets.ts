import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { permissionGranted } from "../authz/catalog.js";
import {
  createPreset,
  deletePresetForOwner,
  findPresetForOwner,
  listPresetsForOwner,
  updatePresetForOwner,
  type ExportPresetRow,
} from "../../repositories/transfer/export-preset.repository.js";
import { requireExporter } from "./export.service.js";
import type { ExporterDefinition } from "./types.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * Named column sets an operator reuses (M57 T57.7, #376).
 *
 * ## D57.7 — a preset is not a permission
 *
 * The one thing to understand about this file. A preset is a shorthand for
 * typing a list of column keys; it confers nothing. So it resolves to a plain
 * `string[]` and that list goes into `resolveExportColumns` at exactly the
 * point a hand-typed list would — **before** the personal-column gate, before
 * the reason check, before anything decides what may be taken.
 *
 * Resolving it AFTER the gate would create a stored bypass: a preset made once
 * by somebody holding `users.personal.export`, cited forever by somebody who
 * does not. That is the ordering bug the whole task is shaped to avoid, and it
 * is the one the sabotage in this task's DoD reintroduces.
 *
 * ## Private, and its existence is not disclosed (AC4)
 *
 * Every read is keyed by owner in the query — see the repository. So somebody
 * else's preset is a **404**, not a 403, and it is indistinguishable from an id
 * that never existed.
 *
 * `SavedView` agrees: an export citing a view belonging to someone else is a
 * 404 too, because the visibility predicate travels into the `where` (see
 * `filters.ts`). This comment used to warn of a disagreement between the two
 * and ask for it to be filed; the disagreement was already gone when it was
 * written, and nothing was filed (#997).
 *
 * ## What a preset does NOT store
 *
 * The filters. Those are `SavedView`'s, cited on the same request through
 * `savedViewId`. Two records, because an operator reuses a column set across
 * several filter sets and a filter set across several column sets, and folding
 * them together would force a row per combination.
 */

/** Bounds on what may be saved. Named so the schema and the service agree. */
export const PRESET_NAME_MAX = 120;
export const PRESET_COLUMNS_MAX = 200;

/** A preset as the API renders it. `columnKeys` is a list of strings, always. */
export interface ExportPresetView {
  id: string;
  exporterKey: string;
  name: string;
  columnKeys: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * The stored `Json` as the list it is.
 *
 * Defensive rather than decorative: the column is `Json`, so a row written by
 * a future migration, a fixture or a hand-edit could hold anything. A preset
 * whose stored value is not a list of strings resolves to an EMPTY list, which
 * the citation path then refuses — rather than reaching `resolveExportColumns`
 * as `[undefined]` and being reported as an unknown column called "undefined".
 */
export function presetColumnKeys(row: ExportPresetRow): string[] {
  if (!Array.isArray(row.columnKeys)) return [];
  return row.columnKeys.filter((key): key is string => typeof key === "string");
}

export function renderPreset(row: ExportPresetRow): ExportPresetView {
  return {
    id: row.id,
    exporterKey: row.exporterKey,
    name: row.name,
    columnKeys: presetColumnKeys(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * What may go in a preset at CREATION time (AC8).
 *
 * An empty list is refused here rather than at citation: an empty file is not a
 * smaller export, and a preset that can only ever be refused is one an operator
 * would have to discover by trying to use it.
 *
 * ## Why an unknown key is refused only when the exporter has no dynamic columns
 *
 * A key must be a column of this exporter — except that an exporter declaring
 * `dynamicColumns` grows columns that only exist once the filters are known
 * (a form's fields, a customer's profile questions), and no amount of checking
 * here can tell a valid one of those from a typo. So the refusal applies where
 * it is knowable, which is most exporters, and the rest are checked at citation
 * by `resolveExportColumns` — which is where AC5 puts the check anyway.
 *
 * Personal columns are deliberately NOT refused here. Saving a preset is not
 * taking anything; the capability question belongs at citation, every time,
 * because the answer changes as an operator's grants change (D57.7).
 */
function assertPresetColumns(definition: ExporterDefinition, keys: readonly string[]): void {
  if (keys.length === 0) throw new BadRequestError({ messageKey: "transfer.preset_no_columns" });
  if (keys.length > PRESET_COLUMNS_MAX) {
    throw new BadRequestError({ messageKey: "transfer.preset_too_many_columns" });
  }
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) {
      throw new BadRequestError({
        messageKey: "transfer.preset_duplicate_column",
        params: { column: key },
      });
    }
    seen.add(key);
  }
  if (definition.dynamicColumns) return;

  const known = new Set(definition.columns.map((column) => column.key));
  const unknown = keys.find((key) => !known.has(key));
  if (unknown !== undefined) {
    throw new BadRequestError({
      messageKey: "transfer.unknown_column",
      params: { column: unknown },
    });
  }
}

/** Trim and bound a name. A blank one is refused rather than stored as "". */
function assertPresetName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > PRESET_NAME_MAX) {
    throw new BadRequestError({ messageKey: "transfer.preset_invalid_name" });
  }
  return trimmed;
}

export interface PresetActor {
  id: string;
  grants: readonly string[];
}

/**
 * Whether this operator may see this exporter at all.
 *
 * A preset for an exporter they may not run is refused with the SAME 404 an
 * unknown exporter key gets — the catalogue answers by omission, and a distinct
 * refusal here would confirm what the catalogue withheld. `requireExporter`
 * gives the 404 for a key that does not exist; this adds the one for a key they
 * cannot see.
 */
function requireVisibleExporter(key: string, actor: PresetActor): ExporterDefinition {
  const definition = requireExporter(key);
  // The base export permission only. The PERSONAL one is not asked about here
  // — a preset naming a personal column is a thing an operator may save and
  // may not be able to run, and conflating the two would let the shape of
  // somebody's preset list depend on a capability they might gain tomorrow.
  // `permissionGranted`, never `grants.includes`: a grant may carry a scope
  // suffix (`users.export:own`), and a plain string comparison refuses a role
  // that holds exactly the permission being asked about (#551).
  if (!permissionGranted(actor.grants, definition.permission)) {
    throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  }
  return definition;
}

export async function listPresets(
  actor: PresetActor,
  exporterKey?: string,
): Promise<ExportPresetView[]> {
  if (exporterKey !== undefined) requireVisibleExporter(exporterKey, actor);
  const rows = await listPresetsForOwner(actor.id, exporterKey);
  return rows.map(renderPreset);
}

export async function getPreset(id: string, actor: PresetActor): Promise<ExportPresetView> {
  const row = await findPresetForOwner(id, actor.id);
  if (!row) throw new NotFoundError({ messageKey: "transfer.preset_not_found" });
  return renderPreset(row);
}

export async function savePreset(
  input: { exporterKey: string; name: string; columnKeys: readonly string[] },
  actor: PresetActor,
): Promise<ExportPresetView> {
  const definition = requireVisibleExporter(input.exporterKey, actor);
  const name = assertPresetName(input.name);
  assertPresetColumns(definition, input.columnKeys);

  try {
    const row = await createPreset({
      ownerId: actor.id,
      exporterKey: definition.key,
      name,
      columnKeys: input.columnKeys,
    });
    return renderPreset(row);
  } catch (error) {
    throw asNameConflict(error);
  }
}

export async function editPreset(
  id: string,
  input: { name?: string; columnKeys?: readonly string[] },
  actor: PresetActor,
): Promise<ExportPresetView> {
  // Read first, keyed by owner, because the columns are validated against the
  // preset's OWN exporter and a caller does not resupply it — an exporter key
  // on a PATCH would be a way to move a preset between exporters, which is a
  // different act from editing one.
  const existing = await findPresetForOwner(id, actor.id);
  if (!existing) throw new NotFoundError({ messageKey: "transfer.preset_not_found" });
  const definition = requireVisibleExporter(existing.exporterKey, actor);

  const name = input.name === undefined ? undefined : assertPresetName(input.name);
  if (input.columnKeys !== undefined) assertPresetColumns(definition, input.columnKeys);

  try {
    const changed = await updatePresetForOwner(id, actor.id, {
      name,
      columnKeys: input.columnKeys,
    });
    if (changed === 0) throw new NotFoundError({ messageKey: "transfer.preset_not_found" });
  } catch (error) {
    throw asNameConflict(error);
  }
  return getPreset(id, actor);
}

export async function removePreset(id: string, actor: PresetActor): Promise<void> {
  const removed = await deletePresetForOwner(id, actor.id);
  if (removed === 0) throw new NotFoundError({ messageKey: "transfer.preset_not_found" });
}

/**
 * Turn the unique-index violation into the refusal it is.
 *
 * The constraint is `(ownerId, exporterKey, name)`. Catching P2002 rather than
 * reading first: two tabs saving "Weekly" at once both pass a prior read, and
 * the index is the only thing that actually decides.
 */
function asNameConflict(error: unknown): unknown {
  if (isUniqueViolation(error)) {
    return new ConflictError({ messageKey: "transfer.preset_name_taken" });
  }
  return error;
}

export interface ResolvePresetInput {
  presetId: string | null;
  /** The columns named directly on the request, or null. */
  columns: readonly string[] | null;
  definition: ExporterDefinition;
  actorId: string;
}

/**
 * The column list this export will use, from a preset or from the request.
 *
 * ⚠️ **This runs BEFORE `resolveExportColumns`, and that ordering is the
 * task.** What comes back is an ordinary list of keys with no memory of where
 * it came from, so every gate downstream treats a preset exactly as it treats a
 * hand-typed list: the personal-column capability, the reason requirement, and
 * AC5's refusal of a column the exporter no longer has.
 *
 * The stale-column case (AC5) is deliberately NOT handled here. Letting
 * `resolveExportColumns` refuse it means one implementation of "is this a
 * column of this exporter", applied to the dynamic set as well as the static
 * one — and a second answer here would be the one that drifts.
 */
export async function resolvePresetColumns(
  input: ResolvePresetInput,
): Promise<readonly string[] | null> {
  if (input.presetId === null) return input.columns;
  if (input.columns !== null) {
    // Two answers to one question. Merging them would produce a file matching
    // neither, and picking one silently is worse than saying no.
    throw new BadRequestError({ messageKey: "transfer.preset_and_columns" });
  }

  const preset = await findPresetForOwner(input.presetId, input.actorId);
  // Somebody else's preset and an id that never existed are the same answer.
  if (!preset) throw new NotFoundError({ messageKey: "transfer.preset_not_found" });

  if (preset.exporterKey !== input.definition.key) {
    // A preset is a claim about ONE exporter's columns. Applied to another it
    // would either name nothing or, worse, happen to name something.
    throw new BadRequestError({
      messageKey: "transfer.preset_wrong_exporter",
      params: { definition: preset.exporterKey },
    });
  }

  const keys = presetColumnKeys(preset);
  if (keys.length === 0) throw new BadRequestError({ messageKey: "transfer.preset_no_columns" });
  return keys;
}
