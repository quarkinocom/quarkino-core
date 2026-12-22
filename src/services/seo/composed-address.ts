import { prisma } from "../../database/prisma.js";
import {
  ancestorIdsIn,
  composedPath,
  hierarchyConfigFor,
} from "../content/entry-hierarchy.service.js";

/**
 * The composed address of entries whose type composes its URLs (F-419).
 *
 * A type that opts into `hierarchy.composedUrls` addresses a child as
 * `/hub/section/piece`, and moving a page writes its redirects to exactly that
 * address (`entry-hierarchy.service.ts`). The canonical and the sitemap used to
 * state `/{slug}` for the same page, so a crawler was told the canonical is a
 * URL that redirects: the defect the canonical exists to prevent.
 *
 * Computed in batch — one read for the types, one for every ancestor any of the
 * rows names — because the sitemap asks for every published entry at once.
 * A row of a type that does not compose gets `null`, and so does a row with no
 * ancestors, which keeps `/{slug}` (`composedPath([], slug)` is that anyway).
 */
export async function withComposedPaths<
  T extends { id: string; slug: string; path: string; contentTypeId: string },
>(rows: readonly T[]): Promise<(T & { composedPath: string | null })[]> {
  if (rows.length === 0) return [];

  const typeIds = [...new Set(rows.map((row) => row.contentTypeId))];
  const types = await prisma.contentType.findMany({
    where: { id: { in: typeIds } },
    select: { id: true, config: true },
  });
  const composing = new Set(
    types.filter((type) => hierarchyConfigFor(type.config).composedUrls).map((type) => type.id),
  );
  if (composing.size === 0) return rows.map((row) => ({ ...row, composedPath: null }));

  const wanted = new Set<string>();
  for (const row of rows) {
    if (!composing.has(row.contentTypeId)) continue;
    for (const id of ancestorIdsIn(row.path, row.id)) wanted.add(id);
  }
  const ancestors =
    wanted.size === 0
      ? []
      : await prisma.entry.findMany({
          where: { id: { in: [...wanted] }, deletedAt: null },
          select: { id: true, slug: true },
        });
  const slugById = new Map(ancestors.map((row) => [row.id, row.slug]));

  return rows.map((row) => {
    if (!composing.has(row.contentTypeId)) return { ...row, composedPath: null };
    const slugs = ancestorIdsIn(row.path, row.id).flatMap((id) => {
      const slug = slugById.get(id);
      return slug ? [slug] : [];
    });
    return { ...row, composedPath: slugs.length > 0 ? composedPath(slugs, row.slug) : null };
  });
}
