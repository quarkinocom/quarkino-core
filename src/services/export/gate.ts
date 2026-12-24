import { mayExport } from "./registry.js";
import { Prisma } from "../../generated/prisma/client.js";
import { ForbiddenError, BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { permissionGranted } from "../authz/catalog.js";
import { scopedQuery } from "../authz/scope.js";
import { tableScope } from "../authz/scoped-tables.js";
import { assertExportColumns } from "./define.js";
import { columnIsPersonal } from "./personal-columns.js";
import type { ExportColumn, ExportScope, ExporterDefinition } from "./types.js";

/**
 * Who may take what (M42 T42.1d) — the milestone's central control.
 *
 * An export that ignores scope is a data breach with a progress bar, and an
 * over-broad one looks perfectly correct until somebody counts the rows. Both
 * failures are silent, which is why everything here refuses rather than
 * narrows.
 *
 * ## Three separate questions, answered in order
 *
 * 1. **May this operator export this entity at all?** `definition.permission`.
 *    No is a 403.
 * 2. **How far do they reach?** `definition.scope.listPermission`, through the
 *    SAME `scopedQuery` every list path uses — see {@link resolveExportScope}
 *    for why it is the list permission and not the export one.
 * 3. **May they take the columns that identify a person?** The separate
 *    capability from D42.4. Asking without it is REFUSED, never quietly
 *    narrowed.
 *
 * ## Why refusing beats narrowing, stated once because it governs two functions
 *
 * An operator who believes they exported addresses and did not will act on
 * incomplete data — they will reconcile against a file that is missing the
 * column they were reconciling on, and nothing will tell them. Being told no is
 * recoverable; being handed a plausible-looking file that quietly omits what
 * was asked for is not.
 */

/** The requester, as the gate needs them. */
export interface ExportActor {
  id: string;
  organizationId: string;
  /** The expanded `resource.action[:scope]` grants this caller holds. */
  grants: readonly string[];
}

/**
 * Refuse an operator who may not run this export at all (AC2).
 *
 * Separate from the scope question below, and deliberately first: "you may not
 * export customers" and "you may export the customers you own" are different
 * answers, and collapsing them would turn the first into an empty file.
 *
 * 🔴 Refused with the SAME 404 an unknown exporter key gets (#1004's rule,
 * applied where the census found it). `exporterCatalog` publishes only the
 * exporters the caller's grants cover, so the set they may NOT run is withheld
 * there — and a 403 here recovers that set one key at a time.
 *
 * Two of this function's three callers had already reached that conclusion and
 * papered over it locally: `requireOwnSchedule` catches this error and rethrows
 * a 404 with the comment "so the surface does not confirm what the catalogue
 * withheld", and `requireVisibleExporter` in `presets.ts` throws this exact
 * `transfer.unknown_definition` for the same condition. The direct request
 * path — `requestExport` — was the one that still answered 403, which is the
 * one an operator can actually probe. Fixing it here rather than there is what
 * makes the three agree instead of two out of three.
 */
export function assertMayExport(definition: ExporterDefinition, actor: ExportActor): void {
  if (!mayExport(actor, definition)) {
    throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  }
}

/**
 * The narrowing this export runs under.
 *
 * The predicate comes from `scopedQuery` — the same function, not a
 * re-implementation — because a parallel implementation is exactly how the
 * file and the grid come to disagree, and the disagreement is discovered by
 * whoever counts the rows rather than by anybody who reviewed it.
 *
 * It resolves the LIST permission, so the rows are the ones the caller could
 * have listed (AC1). A caller with no list scope is refused: they could have
 * listed nothing, and an empty file would report success for an export that
 * never had anything to take.
 */
export function resolveExportScope(
  definition: ExporterDefinition,
  actor: ExportActor,
): ExportScope {
  const owner = definition.scope.owner;
  const query = scopedQuery(
    actor.grants,
    definition.scope.listPermission,
    // A model with no operator-owner column still goes through the shared
    // helper: the organisation narrowing and the `:all_orgs` widening are the
    // same code either way. The placeholder is never reached, because an
    // `:own` grant on such an exporter is refused just below rather than
    // applied to a column that does not mean what it would need to.
    owner?.field ?? "id",
    owner?.column ?? Prisma.raw('"id"'),
    actor.id,
    actor.organizationId,
  );

  if (!query.allowed || query.scope === null) {
    throw new ForbiddenError({ messageKey: "transfer.export_forbidden" });
  }
  if (query.scope === "own" && !owner) {
    // Refused rather than widened to `all`. Widening would hand an `:own`
    // holder the whole instance, which is the largest possible version of the
    // mistake this file exists to prevent.
    throw new ForbiddenError({ messageKey: "transfer.export_scope_unsupported" });
  }

  // The ORGANISATION half applies only to a model that HAS an organisation.
  // `scopedQuery` adds it unconditionally, which is right for the models it was
  // written for and wrong for a `global_()` one — a customer export narrowed by
  // `organizationId` would name a column `users` does not have and fail every
  // run. The answer comes from `scoped-tables.ts`, so an exporter cannot hold a
  // different opinion about who owns a row than the rest of the system does.
  const { organizationId: orgPredicate, ...record } = query.where as {
    organizationId?: string;
  };
  const owned = tableScope()[definition.scope.model]?.scope === "organization";

  return {
    scope: query.scope,
    orgScope: query.orgScope,
    where:
      owned && orgPredicate !== undefined ? { ...record, organizationId: orgPredicate } : record,
    organizationId: actor.organizationId,
    actorId: actor.id,
  };
}

/**
 * Every column this export could write, static and dynamic.
 *
 * The dynamic ones are validated HERE, by the same `assertExportColumns` the
 * boot guard runs — a definition that produced a column with no source would
 * otherwise have found the way around the personal-data gate.
 */
export async function availableColumns(
  definition: ExporterDefinition,
  filters: Record<string, unknown>,
  scope: ExportScope,
): Promise<ExportColumn[]> {
  if (!definition.dynamicColumns) return [...definition.columns];
  const dynamic = await definition.dynamicColumns(filters, scope);
  const all = [...definition.columns, ...dynamic];
  assertExportColumns(definition.key, all);
  return all;
}

/** What the column gate decided, and what the job records. */
export interface GatedColumns {
  columns: ExportColumn[];
  /** Whether any personal column is included, which drives the audit and the reason. */
  includesPersonal: boolean;
}

/**
 * The columns this export will actually write (AC3, AC4).
 *
 * `requested` is the operator's chosen subset, or null for "everything this
 * exporter offers". The two cases differ in one important way and it is worth
 * saying plainly:
 *
 * - An EXPLICIT request naming a personal column without the capability is
 *   **refused**. They asked for it; they must be told no.
 * - The DEFAULT — no column list at all — is not a request for the personal
 *   columns, it is the absence of one. So it yields the impersonal set for an
 *   operator without the capability, and the full set for one with it. Refusing
 *   the default would make the ordinary export unusable for everybody who does
 *   not hold the second permission, which is most people.
 */
export async function resolveExportColumns(
  definition: ExporterDefinition,
  actor: ExportActor,
  requested: readonly string[] | null,
  mayTakePersonal: boolean,
  filters: Record<string, unknown>,
  scope: ExportScope,
): Promise<GatedColumns> {
  const all = await availableColumns(definition, filters, scope);
  // A column gated on its own permission (#758) is absent for an operator who
  // does not hold it — from the default set, and from the set an explicit
  // request is checked against, so naming one is the refusal below rather
  // than an unknown column.
  const available = all.filter(
    (column) =>
      column.permission === undefined || permissionGranted(actor.grants, column.permission),
  );
  if (requested === null) {
    const columns = mayTakePersonal
      ? [...available]
      : available.filter((column) => !columnIsPersonal(column));
    if (columns.length === 0) {
      // Every column of this exporter is a person's and the caller holds
      // nothing. An empty file would be a successful-looking export of a header
      // row, which is worse than the refusal.
      throw new ForbiddenError({ messageKey: "transfer.personal_columns_refused" });
    }
    return { columns, includesPersonal: columns.some((column) => columnIsPersonal(column)) };
  }

  // Refused, not narrowed — the module note's rule. An operator who asked for
  // the cost column and received a file without it would reconcile against a
  // figure that is not there.
  const allowed = new Set(available.map((column) => column.key));
  const withheld = all.find((column) => requested.includes(column.key) && !allowed.has(column.key));
  if (withheld) {
    throw new ForbiddenError({
      messageKey: "transfer.column_forbidden",
      params: { column: withheld.key },
    });
  }

  const byKey = new Map(available.map((column) => [column.key, column]));
  const unknown = requested.filter((key) => !byKey.has(key));
  if (unknown.length > 0) {
    throw new BadRequestError({
      messageKey: "transfer.unknown_column",
      params: { column: unknown[0]! },
    });
  }

  // ONE FILE ORDER, ALWAYS — the exporter's, never the caller's (T57.7 AC1).
  //
  // The requested list is a SET of keys; the order they were typed in is an
  // accident of how the caller assembled it. Honouring it would mean two
  // exports of the same three columns, one cited from a preset and one typed
  // by hand, producing files with different headers — and a downstream reader
  // that indexes by position breaking on whichever one it did not see first.
  // `types.ts` already calls `definition.columns` "file order"; this is what
  // makes that true for a partial selection too.
  const wanted = new Set(requested);
  const columns = available.filter((column) => wanted.has(column.key));
  const personal = columns.filter((column) => columnIsPersonal(column));
  if (personal.length > 0 && !mayTakePersonal) {
    throw new ForbiddenError({ messageKey: "transfer.personal_columns_refused" });
  }
  if (columns.length === 0) {
    throw new BadRequestError({ messageKey: "transfer.no_columns" });
  }
  return { columns, includesPersonal: personal.length > 0 };
}

/**
 * D42.4's asymmetry: a personal-column export states a reason, an ordinary one
 * does not.
 *
 * The asymmetry IS the decision, not an oversight. Accountability under
 * Art. 5(2) means a supervisory authority asking *why was this taken* has an
 * answer that exists, and Art. 30's record of processing is built from exactly
 * this. Requiring a reason for every CSV of product SKUs would be friction that
 * teaches operators to type "export" in the box, which is worse than not asking
 * — a box everybody fills with noise records nothing.
 *
 * A reason supplied where none is required is refused too, rather than stored
 * and ignored: a field that is sometimes recorded and sometimes silently
 * dropped is a field nobody can rely on afterwards.
 */
export function resolveExportReason(
  includesPersonal: boolean,
  reason: string | null,
): string | null {
  const trimmed = reason?.trim() ?? "";
  if (includesPersonal && trimmed.length === 0) {
    throw new BadRequestError({ messageKey: "transfer.reason_required" });
  }
  if (!includesPersonal && trimmed.length > 0) {
    throw new BadRequestError({ messageKey: "transfer.reason_not_required" });
  }
  return includesPersonal ? trimmed : null;
}
