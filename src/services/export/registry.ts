import { localiseFilterSchema } from "../../i18n/filter-labels.js";
import { grantsSpeakForTheInstance } from "../authz/admin-access.js";
import { composedMap } from "../../modules/composed.js";
import { permissionGranted } from "../authz/catalog.js";
import { columnIsPersonal } from "./personal-columns.js";
import { columnLabel, transferText } from "./labels.js";
import { EXPORT_FORMATS, type ExporterCatalogItem, type ExporterDefinition } from "./types.js";

/**
 * The exporter registry (M42 T42.1a), built exactly as the report and
 * dashboard-widget registries are: each module contributes its exporters
 * through its manifest, by explicit import — no filesystem scan, so the set is
 * deterministic and nothing loads by accident — and the duplicate-key guard
 * runs when they are composed.
 *
 * ## The list is deliberately short, and what is ABSENT is a decision
 *
 * D42.4: credential- and secret-bearing models are simply not exportable. No
 * exporter is registered for password hashes, TOTP secrets, recovery codes,
 * session and refresh tokens, WebAuthn credentials, API and webhook secrets, or
 * payment instrument data. That is a registration-time refusal rather than a
 * column filter, because a column filter is a thing somebody can widen — and it
 * reuses the never-send rule already settled for provider egress rather than
 * writing a second list of secrets.
 *
 * Which exporters an instance offers is its modules' (M72 T72.2, M76 D76.4):
 * each is contributed by the manifest of the module whose data it reads, the
 * registry holds the ones the answering app composed, and the kernel lists
 * none of them. The catalogue answers in composition order: the kernel's,
 * then each module's, in dependency order.
 */

/**
 * Build the keyed registry.
 *
 * A duplicate key would silently make one of two exporters unreachable, and
 * which one depends on import order — the worst kind of bug to be told about
 * at run time, and on this surface the difference between two files.
 */
function buildRegistry(
  definitions: readonly ExporterDefinition[],
): Map<string, ExporterDefinition> {
  const map = new Map<string, ExporterDefinition>();
  for (const def of definitions) {
    if (map.has(def.key)) {
      throw new Error(`Duplicate exporter key registered: "${def.key}"`);
    }
    map.set(def.key, def);
  }
  return map;
}

const REGISTRY = composedMap("exporters", buildRegistry);

export function getExporter(key: string): ExporterDefinition | undefined {
  return REGISTRY.get(key);
}

export function hasExporter(key: string): boolean {
  return REGISTRY.has(key);
}

export function allExporters(): ExporterDefinition[] {
  return [...REGISTRY.values()];
}

/** Who asks for a file, as far as offering it goes. */
export interface TransferCaller {
  grants: readonly string[];
  organizationId: string;
}

/** Whether a caller may run an exporter or an importer: the one answer both registries give. */
export function mayTransfer(
  { grants, organizationId }: TransferCaller,
  def: { permission: string; instanceOnly?: true },
): boolean {
  return (
    permissionGranted(grants, def.permission) &&
    (!def.instanceOnly || grantsSpeakForTheInstance({ grants, organizationId }, def.permission))
  );
}

/**
 * May this caller run this exporter at all?
 *
 * The list endpoint and the run path ask this same question, so an exporter
 * visible in the catalog is one the caller can actually run — a list that
 * showed more than that would be a menu of refusals.
 */
export function mayExport(caller: TransferCaller, def: ExporterDefinition): boolean {
  return mayTransfer(caller, def);
}

/**
 * May this grant set take this exporter's PERSONAL columns (D42.4)?
 *
 * False for an exporter that has none — there is nothing to unlock, and
 * answering true would make the flag mean "this caller is privileged" rather
 * than "this export will carry names".
 */
export function mayExportPersonal(grants: Iterable<string>, def: ExporterDefinition): boolean {
  if (!def.personalColumnPermission) return false;
  return permissionGranted(grants, def.personalColumnPermission);
}

/** The exporters this grant set may run, as the panel needs them. */
export function exporterCatalog(caller: TransferCaller, locale: string): ExporterCatalogItem[] {
  const held = [...caller.grants];
  return allExporters()
    .filter((def) => mayExport(caller, def))
    .map((def) => ({
      key: def.key,
      ...transferText(def, locale),
      // A column this caller may not take is not offered to them (#758), on
      // the omission rule the list of exporters itself follows (#1004).
      columns: def.columns
        .filter(
          (column) => column.permission === undefined || permissionGranted(held, column.permission),
        )
        .map((column) => ({
          key: column.key,
          ...columnLabel(column, locale),
          type: column.type,
          personal: columnIsPersonal(column),
        })),
      mayIncludePersonal: mayExportPersonal(held, def),
      filterSchema: localiseFilterSchema(def.filterSchema, locale),
      formats: EXPORT_FORMATS,
      savedViewResource: def.savedViewResource ?? null,
    }));
}

/** Test seam — build a registry from arbitrary definitions to assert the guards. */
export { buildRegistry as buildRegistryForTests };

/**
 * Test seam — register an exporter against the LIVE registry, so the endpoints,
 * the queue, the gate and the storage path can be exercised against a
 * definition that exists only in a test.
 *
 * This is what makes T42.1a AC3 assertable rather than reviewed: an exporter
 * added this way is served by the same six routes with no route change at all,
 * which is the milestone's whole promise. Always paired with
 * `removeTestExporters` in teardown — the registry is process-wide, and a
 * definition left behind would leak into whatever ran next.
 */
export function addTestExporters(definitions: ExporterDefinition[]): void {
  REGISTRY.addForTests(definitions, (def) => def.key);
}

export function removeTestExporters(keys: string[]): void {
  REGISTRY.removeForTests(keys);
}
