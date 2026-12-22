import { listTypeIdsAttachingField } from "../../repositories/content/content-field.repository.js";
import { bustCatalogFacets } from "../../lib/cache/catalog-facets-cache.js";
import { bustPageDependency } from "./content-page.service.js";

/**
 * Drop what was composed from a definition that has just changed (#1422).
 *
 * Every page of a type that attaches the field renders its label, its config
 * and the values stored under its key, and a forced rename or a widening
 * rewrites those values in every entry that holds one. The storefront's facet
 * counts read the same three: a facet is a single choice, and widening it to a
 * multiple one changes every bucket. Nothing here called a bust until #1422:
 * the scanner the cache registry reads had attributed the widening's entry
 * writes to its `migrate` parameter, so the rule never saw this function write
 * an entry, and the pages went stale for their TTL (an hour), the counts for
 * theirs (60 s).
 */
export async function bustTypesAttaching(fieldId: string): Promise<void> {
  for (const typeId of await listTypeIdsAttachingField(fieldId)) {
    await bustPageDependency("content_type", typeId);
  }
  await bustCatalogFacets();
}
