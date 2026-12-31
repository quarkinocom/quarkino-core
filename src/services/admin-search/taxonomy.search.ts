import { prisma } from "../../database/prisma.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";

/** Taxonomy terms — matches the term name or slug (any status). */
export const taxonomySearchProvider = defineAdminSearchProvider({
  key: "terms",
  order: 50,
  label: "Taxonomy terms",
  labelKey: "content_nav.search.terms",
  type: "term",
  capability: "taxonomy:manage",
  run: async (query, limit): Promise<AdminSearchHit[]> => {
    const rows = await prisma.term.findMany({
      where: {
        OR: [
          { name: { contains: query, mode: "insensitive" } },
          { slug: { contains: query, mode: "insensitive" } },
        ],
      },
      orderBy: { name: "asc" },
      take: limit,
      select: { id: true, name: true, slug: true, taxonomy: { select: { key: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      title: r.name,
      subtitle: `${r.taxonomy.key} · ${r.slug}`,
      type: "term",
      adminPath: `/content/taxonomy/${r.taxonomy.key}/terms/${r.id}`,
    }));
  },
});
