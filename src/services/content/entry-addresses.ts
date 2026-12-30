import { findContentTypesForAddresses } from "../../repositories/content/content-type.repository.js";
import type { EntryWithComposition } from "../../repositories/content/entry.repository.js";
import { entryPathsOf } from "../seo/entry-paths.js";

/**
 * Where each of these entries lives on the site, by its id, for the answers the
 * panel reads: `entryPathsOf`, which the canonical and the sitemap state too.
 * An entry whose type has no pages of its own is absent, and so is a template,
 * which never goes live. One read for the types and at most one for the
 * ancestors, however many entries there are.
 */
export async function entryAddressesFor(
  entries: readonly EntryWithComposition[],
): Promise<Map<string, string>> {
  const live = entries.filter((entry) => !entry.isTemplate);
  if (live.length === 0) return new Map();
  const types = new Map(
    (await findContentTypesForAddresses([...new Set(live.map((e) => e.contentTypeId))])).map(
      (type) => [type.id, type],
    ),
  );
  return entryPathsOf(
    live.flatMap((entry) => {
      const contentType = types.get(entry.contentTypeId);
      return contentType?.isRoutable ? [{ ...entry, contentType }] : [];
    }),
  );
}

/** The same of one entry. */
export async function entryAddressFor(entry: EntryWithComposition): Promise<string | null> {
  return (await entryAddressesFor([entry])).get(entry.id) ?? null;
}
