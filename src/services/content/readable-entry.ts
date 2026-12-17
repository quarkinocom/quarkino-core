import { findEntryBySlug } from "../../repositories/content/entry.repository.js";
import { resolveEntitlements } from "../membership/entitlement.service.js";
import { isVisible } from "../membership/content-gate.js";

/** Who is reading a public entry, and through which storefront (#1106). */
export interface EntryReader {
  /** The signed-in caller, or null for a guest. */
  userId: string | null;
  /** The storefront's organisation, or null for the whole instance. */
  storefront: string | null;
}

/** A reader with no account and no storefront: the narrowest public reader. */
export const ANONYMOUS_READER: EntryReader = { userId: null, storefront: null };

/**
 * The published entry a public reader may read, or null (F-054).
 *
 * THE answer to "may this caller read this entry", for every public route that
 * names an entry by type and slug: published, not restricted to a role
 * (`findEntryBySlug`'s public visibility), in the storefront's organisation, and
 * not gated by an entitlement the reader lacks (`isVisible`). The detail read
 * made all four checks; the album, the comments, the reactions, the spec sheet,
 * the comparison and the trail made the first two only, so a members-only
 * entry's slug opened all of them, on any storefront.
 *
 * Null for every refusal alike: the caller answers its own 404, and "it exists
 * but is not yours" is not something it may tell.
 */
export async function findReadableEntry(
  contentTypeId: string,
  slug: string,
  locale: string,
  reader: EntryReader,
) {
  const entry = await findEntryBySlug(contentTypeId, slug, locale, { publishedOnly: true });
  if (!entry) return null;
  if (reader.storefront && entry.organizationId !== reader.storefront) return null;
  const entitlements = await resolveEntitlements(reader.userId, {
    organizationId: entry.organizationId,
  });
  return isVisible(entry, entitlements) ? entry : null;
}
