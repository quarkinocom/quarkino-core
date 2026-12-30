import { canonicalPathOf, type CanonicalSubject } from "./canonical-url.js";
import { withComposedPaths } from "./composed-address.js";

/**
 * Where each of these entries lives on the site, by its id: the address its
 * canonical and the sitemap state (`canonicalPathOf`, over the address its type
 * composes). For an answer that links to entries it lists: at most two reads,
 * however many there are.
 */
export async function entryPathsOf(
  rows: readonly (CanonicalSubject & {
    id: string;
    path: string;
    contentTypeId: string;
    contentType?: { key: string; config?: unknown };
  })[],
): Promise<Map<string, string>> {
  const composed = await withComposedPaths(rows);
  return new Map(
    composed.flatMap((row) => {
      // A declared path that is no path at all leaves the entry where it would
      // be with none declared.
      const path = canonicalPathOf(row) ?? canonicalPathOf({ ...row, seo: null });
      return path === null ? [] : [[row.id, path] as const];
    }),
  );
}
