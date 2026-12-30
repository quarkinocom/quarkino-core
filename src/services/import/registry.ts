import { filterLabel } from "../../i18n/filter-labels.js";
import { mayTransfer, type TransferCaller } from "../export/registry.js";
import { composedMap } from "../../modules/composed.js";
import type { ResolvedImporter } from "./define.js";
import { importParamsSchema, withholdColumns } from "./dynamic-columns.js";
import { isRequiredColumn } from "./required-columns.js";
import { columnLabel, transferText } from "../export/labels.js";
import type { ImporterCatalogItem } from "./types.js";

/**
 * The importer registry (M42 T42.2a), built exactly as the exporter registry
 * is: each module contributes its importers through its manifest, and the
 * duplicate-key guard runs when they are composed.
 *
 * ## The list is still shorter than the exporters', and that is the decision
 *
 * Reading a catalogue out is a disclosure; writing one back changes what
 * customers are charged and what the shop knows about them, and the set of
 * entities that may be bulk-written stays deliberately a fraction of the set
 * that may be bulk-read. An entity gains an importer by someone deciding it
 * should have one, not by having an exporter — which is why eight exporters have
 * produced five importers, and orders, order lines and submissions have none.
 *
 * Which importers an instance offers is its modules' (M72 T72.2, M76 D76.4),
 * as for the exporters: the kernel lists none of them, and they answer in
 * composition order. Each is defined with the exporter it pairs with, and a
 * composition refuses an importer whose exporter it does not also hold.
 */

function buildRegistry(definitions: readonly ResolvedImporter[]): Map<string, ResolvedImporter> {
  const map = new Map<string, ResolvedImporter>();
  for (const def of definitions) {
    if (map.has(def.key)) {
      throw new Error(`Duplicate importer key registered: "${def.key}"`);
    }
    map.set(def.key, def);
  }
  return map;
}

const REGISTRY = composedMap("importers", buildRegistry);

export function getImporter(key: string): ResolvedImporter | undefined {
  return REGISTRY.get(key);
}

export function allImporters(): ResolvedImporter[] {
  return [...REGISTRY.values()];
}

/** May this caller run this importer at all? */
export function mayImport(caller: TransferCaller, def: ResolvedImporter): boolean {
  return mayTransfer(caller, def);
}

/** The importers this grant set may run, as the panel needs them. */
export function importerCatalog(caller: TransferCaller, locale: string): ImporterCatalogItem[] {
  const held = [...caller.grants];
  return allImporters()
    .filter((def) => mayImport(caller, def))
    .map((whole) => {
      // The columns THIS caller may write (#758): a column they may not is not
      // offered, as the export catalogue does not offer one they may not take.
      const def = withholdColumns(whole, held);
      const params = importParamsSchema(def);
      return {
        key: def.key,
        ...transferText(def, locale),
        columns: def.columns.map((column) => ({
          key: column.key,
          ...columnLabel(column, locale),
          type: column.type,
          readOnly: column.readOnly,
          required: isRequiredColumn(def, column),
        })),
        matchColumns: [...def.match.columns],
        matchAnyOf: def.match.anyOf === true,
        // From the importer's OWN narrowed schema, not the exporter's filters:
        // the panel must ask for exactly the parameters that decide the column
        // set, and an exporter's date-range filter is not one of them.
        columnParams: Object.keys(params.properties ?? {}).map((key) => ({
          key,
          ...filterLabel(key, params.properties[key], locale),
          required: (params.required ?? []).includes(key),
        })),
      };
    });
}

/** Test seam — assert the guards against arbitrary definitions. */
export { buildRegistry as buildRegistryForTests };

/**
 * Test seam — register against the LIVE registry, so the endpoints, the queue
 * and the gate can be exercised against a definition that exists only in a
 * test. Always paired with `removeTestImporters` in teardown.
 */
export function addTestImporters(definitions: ResolvedImporter[]): void {
  REGISTRY.addForTests(definitions, (def) => def.key);
}

export function removeTestImporters(keys: string[]): void {
  REGISTRY.removeForTests(keys);
}
