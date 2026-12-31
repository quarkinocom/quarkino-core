import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";

/**
 * UGC — matches a body snippet or the author's email. Gated by `ugc:manage` so
 * only a moderator can locate a post. Deep-links into the moderation detail.
 */
export const ugcSearchProvider = defineAdminSearchProvider({
  key: "ugc",
  order: 100,
  label: "Reviews & comments",
  labelKey: "engagement_nav.search.ugc",
  type: "ugc",
  capability: "ugc:manage",
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    const rows = await prisma.ugcPost.findMany({
      where: {
        deletedAt: null,
        ...whereForOrg("own_org", ctx.organizationId),
        OR: [
          { bodySource: { contains: query, mode: "insensitive" } },
          { authorEmail: { contains: query, mode: "insensitive" } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, kind: true, status: true, bodySource: true, authorEmail: true },
    });
    return rows.map((r) => ({
      id: r.id,
      title: r.bodySource.slice(0, 60),
      subtitle: `${r.kind.toLowerCase()} · ${r.status}${r.authorEmail ? ` · ${r.authorEmail}` : ""}`,
      type: "ugc",
      adminPath: `/engagement/ugc/${r.id}`,
    }));
  },
});
