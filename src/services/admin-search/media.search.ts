import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";

/** Media assets — matches the display/download filename. */
export const mediaSearchProvider = defineAdminSearchProvider({
  key: "media",
  order: 70,
  label: "Media",
  labelKey: "search.group.media",
  type: "asset",
  capability: "media:manage",
  // The library list asks for this; a reader who may list may search (F-408).
  permission: "media.list",
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    const rows = await prisma.asset.findMany({
      where: {
        originalName: { contains: query, mode: "insensitive" },
        ...whereForOrg("own_org", ctx.organizationId),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, originalName: true, mimeType: true },
    });
    return rows.map((r) => ({
      id: r.id,
      title: r.originalName,
      subtitle: r.mimeType,
      type: "asset",
      adminPath: `/content/media/${r.id}`,
    }));
  },
});
