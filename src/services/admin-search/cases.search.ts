import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";

/**
 * Cases — matches a tracking code or the owner's email, either one anywhere in the text. Gated by
 * `cases:manage` so only a case officer can locate a case (which links a person
 * to a legally-sensitive record). The answer payload never surfaces here — this
 * only deep-links into the CRM detail screen.
 */
export const casesSearchProvider = defineAdminSearchProvider({
  key: "cases",
  order: 90,
  label: "Cases",
  type: "case",
  capability: "cases:manage",
  feature: "cases",
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    const rows = await prisma.case.findMany({
      where: {
        ...whereForOrg("own_org", ctx.organizationId),
        OR: [
          { trackingCode: { contains: query, mode: "insensitive" } },
          { user: { email: { contains: query, mode: "insensitive" } } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        trackingCode: true,
        status: true,
        user: { select: { email: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      title: r.trackingCode,
      subtitle: r.user.email ? `${r.user.email} · ${r.status}` : r.status,
      type: "case",
      adminPath: `/engagement/cases/${r.id}`,
    }));
  },
});
