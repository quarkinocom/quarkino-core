import { namedInRefusal } from "../../i18n/filter-labels.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { coerceSchemaValue, schemaDefaults, type TinySchema } from "../../utils/tiny-schema.js";
import {
  findVisibleViewById,
  findVisibleViewNames,
} from "../../repositories/admin/saved-view.repository.js";
import { perViewReach } from "../admin/saved-view-reach.js";
import type { ExporterDefinition } from "./types.js";

/**
 * Where an export's filters come from (M42 T42.1h).
 *
 * The idea is the precedent's `withElectors()`: an export should produce
 * exactly what the operator is looking at, using the filters they already set.
 * A second filter implementation for export is the obvious shortcut and it
 * guarantees the file and the grid eventually disagree — with the disagreement
 * found by whoever reconciles the two, months later, rather than by anybody who
 * reviewed it.
 *
 * ## Resolved once, at REQUEST time, and recorded on the job
 *
 * A saved view is dereferenced here and the resulting filter set is written
 * onto the job. Recording "saved view 7" instead would stop explaining anything
 * the moment somebody edits view 7 — the file would be evidence of a query
 * nobody can reconstruct, which is the opposite of what T42.1h AC4 is for.
 */

/**
 * ## Any view the requester can SEE may drive an export — D57.8
 *
 * M42 T42.1h took the narrower reading: only the owner's own. That is now
 * overturned, and the argument that overturns it was already written in the
 * old comment — scope is applied independently, so a shared view **cannot**
 * widen what anybody sees. The rows an export returns come from
 * `resolveExportScope`, which resolves the REQUESTER's list permission and
 * knows nothing about who saved the view. A view contributes a filter set and
 * nothing else.
 *
 * What remains is who may see the view at all, and that question already has
 * exactly one answer: `visibleToAdmin` in the saved-view repository, the same
 * predicate the grid's own list uses. It is CALLED rather than restated —
 * a second implementation of "may this person see this view" is how a view
 * that is invisible on the grid becomes exportable through the API, and the
 * disagreement would be found by whoever noticed a file they should not have.
 *
 * The visibility travels into the `where`, so a PRIVATE view belonging to
 * somebody else is **404** rather than 403 (AC4): it is indistinguishable from
 * an id that never existed, which is what a private record's existence being
 * undisclosed actually means.
 *
 * `transfer.saved_view_not_yours` is therefore thrown from nowhere, and it has
 * been deleted from both catalogues (#997). The justification that used to
 * stand here — that the mutation path still needs it — was simply untrue:
 * `requireOwnedView` answers `admin.saved_view_not_found` and
 * `admin.only_the_owner_may_modify_a`, and has never thrown this key.
 */

export interface ResolveFiltersInput {
  definition: ExporterDefinition;
  actorId: string;
  /** Which roles the requester holds — a ROLE-scoped view reaches them or not. */
  actorRoleIds: readonly string[];
  /**
   * The requester's grants. A report favourite reaches them only while they may
   * run its report (#406), and one that does not reach them is not a view here.
   */
  actorGrants: readonly string[];
  /** An explicit filter set, or `{}` when the caller named a saved view instead. */
  filters: Record<string, unknown>;
  savedViewId: string | null;
}

/**
 * The filter set this export will run with — validated, defaulted, and flat.
 *
 * Every filter is checked against the exporter's OWN declared `filterSchema`.
 * A filter it does not declare is REFUSED rather than ignored: an ignored
 * filter produces a file with more rows than the operator asked for, which
 * looks exactly like a correct file.
 */
export async function resolveExportFilters(
  input: ResolveFiltersInput,
): Promise<Record<string, unknown>> {
  return applyFilterSchema(input.definition.filterSchema, await sourceFilters(input));
}

/**
 * One declared schema applied to one supplied set: defaults, coercion, required.
 *
 * Extracted so the IMPORT side can reuse it (T57.4a). An importer's column
 * parameters are a NARROWING of its exporter's `filterSchema` — the same keys,
 * the same declared types, the same three refusals — and a second
 * implementation of "is this key declared, and is this value that type" is how
 * `typeKey` comes to mean one thing going out and another coming back in.
 *
 * The three refusals, and why each is a refusal rather than a shrug:
 *
 * - **Undeclared key.** Ignoring it produces a file with more rows than the
 *   operator asked for, which looks exactly like a correct file.
 * - **Uncoercible value.** The same, one type at a time.
 * - **Missing required.** A definition that says it cannot answer without a
 *   value must not be handed `undefined` and left to decide per row.
 */
export function applyFilterSchema(
  schema: TinySchema,
  supplied: Record<string, unknown>,
): Record<string, unknown> {
  const properties = schema.properties ?? {};

  const out: Record<string, unknown> = { ...schemaDefaults(schema) };
  for (const [key, raw] of Object.entries(supplied)) {
    if (raw === undefined || raw === null || raw === "") continue;
    const property = properties[key];
    if (!property) {
      // Refused, not dropped. `additionalProperties: false` on the definition
      // is what makes this checkable, and `define.ts` refuses a definition
      // without it for exactly this reason.
      throw new BadRequestError({
        messageKey: "transfer.unknown_filter",
        params: { filter: key },
        details: { filter: key },
      });
    }
    const coerced = coerceSchemaValue(property, raw);
    if (!coerced.ok) {
      throw new BadRequestError({
        messageKey: "transfer.invalid_filter",
        ...namedInRefusal({ filter: { ...property, key } }),
        details: { filter: key },
      });
    }
    out[key] = coerced.value;
  }

  for (const required of schema.required ?? []) {
    if (out[required] === undefined) {
      throw new BadRequestError({
        messageKey: "transfer.missing_filter",
        ...namedInRefusal({ filter: { ...properties[required], key: required } }),
        details: { filter: required },
      });
    }
  }
  return out;
}

/**
 * The saved view each job took its filters from (#222): its id, and its name
 * while the reader may still see it. A view deleted, or no longer shared with
 * them, is a null name: the job still came from one.
 */
export async function savedViewsOf(
  jobs: readonly { savedViewId: string | null }[],
  reader: { id: string; roleIds: readonly string[] },
): Promise<(savedViewId: string | null) => { id: string; name: string | null } | null> {
  const ids = [...new Set(jobs.flatMap((job) => job.savedViewId ?? []))];
  const names = await findVisibleViewNames(ids, reader.id, reader.roleIds);
  return (id) => (id === null ? null : { id, name: names.get(id) ?? null });
}

/**
 * The filters as supplied — from a saved view, or explicitly, never both.
 *
 * Refusing both rather than merging them: an operator who sent a view AND a
 * filter has two ideas about what they want, and silently picking one is how
 * they end up with a file that matches neither.
 */
async function sourceFilters(input: ResolveFiltersInput): Promise<Record<string, unknown>> {
  const explicit = Object.keys(input.filters).length > 0;
  if (input.savedViewId === null) return input.filters;
  if (explicit) {
    throw new BadRequestError({ messageKey: "transfer.filters_and_saved_view" });
  }

  const view = await findVisibleViewById(input.savedViewId, input.actorId, input.actorRoleIds);
  // A view they may not see and an id that never existed are one answer.
  if (!view) throw new NotFoundError({ messageKey: "transfer.saved_view_not_found" });
  // …and so is a report favourite whose report they may not run (#406). The
  // wrong-screen refusal below names the view's screen, which would confirm the
  // favourite exists to somebody the saved-view list hides it from.
  const reach = perViewReach(view.resource);
  if (reach && !reach.reaches(view.query, input.actorGrants)) {
    throw new NotFoundError({ messageKey: "transfer.saved_view_not_found" });
  }

  // The view has to be OF the screen this exporter is the file version of
  // (AC5). A view of the orders grid cited on a customer export is a filter
  // set that might happen to coerce, producing a file for a question nobody
  // asked — and an exporter with no grid at all (`savedViewResource`
  // undefined) has no view that could belong to it.
  if (input.definition.savedViewResource !== view.resource) {
    throw new BadRequestError({
      messageKey: "transfer.saved_view_wrong_resource",
      params: {
        view: view.resource,
        definition: input.definition.savedViewResource ?? input.definition.key,
      },
    });
  }

  const query = view.query;
  if (typeof query !== "object" || query === null || Array.isArray(query)) {
    // Its own key rather than the wrong-screen one it used to share: that
    // message now names both screens, and a refusal with unfilled placeholders
    // in it is worse than no message at all.
    throw new BadRequestError({ messageKey: "transfer.saved_view_query_invalid" });
  }
  // The named shape says which part of it is the filters (#147).
  // Asked of `filters` alone: a query saved flat may carry a `sort` too, and
  // reading that one as named would drop its filters and widen the file.
  const { filters: named } = query as { filters?: unknown };
  if (typeof named === "object" && named !== null && !Array.isArray(named)) {
    return named as Record<string, unknown>;
  }
  // A view saved flat, before it was named: `query` is the WHOLE grid query — sort, page and filters.
  // Only the filters travel: paging an export would produce a file that is one
  // screen of the answer, and a sort is the file's own business.
  const { sort, page, pageSize, columns, ...filters } = query as Record<string, unknown>;
  void sort;
  void page;
  void pageSize;
  void columns;
  return filters;
}
