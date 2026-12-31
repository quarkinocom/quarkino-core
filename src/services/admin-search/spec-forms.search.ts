import { prisma } from "../../database/prisma.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";

/** Spec forms — matches the form name or machine key. */
export const specFormsSearchProvider = defineAdminSearchProvider({
  key: "spec_forms",
  order: 80,
  label: "Spec forms",
  labelKey: "content_nav.search.spec_forms",
  type: "spec_form",
  capability: "specs:manage",
  feature: "specs",
  run: async (query, limit): Promise<AdminSearchHit[]> => {
    const rows = await prisma.specForm.findMany({
      where: {
        OR: [
          { name: { contains: query, mode: "insensitive" } },
          { key: { contains: query, mode: "insensitive" } },
        ],
      },
      orderBy: { name: "asc" },
      take: limit,
      select: { id: true, name: true, key: true, isActive: true },
    });
    return rows.map((r) => ({
      id: r.id,
      title: r.name,
      subtitle: `${r.key}${r.isActive ? "" : " · inactive"}`,
      type: "spec_form",
      adminPath: `/content/spec-forms/${r.id}`,
    }));
  },
});
