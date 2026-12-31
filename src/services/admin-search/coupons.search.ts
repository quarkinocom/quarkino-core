import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";

/** Coupons — matches the code or its description. */
export const couponsSearchProvider = defineAdminSearchProvider({
  key: "coupons",
  order: 40,
  label: "Coupons",
  labelKey: "commerce_nav.search.coupons",
  type: "coupon",
  capability: "coupons:manage",
  feature: "coupons",
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    const rows = await prisma.coupon.findMany({
      where: {
        ...whereForOrg("own_org", ctx.organizationId),
        OR: [
          { code: { contains: query, mode: "insensitive" } },
          { description: { contains: query, mode: "insensitive" } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, code: true, description: true, isActive: true },
    });
    return rows.map((r) => ({
      id: r.id,
      title: r.code,
      subtitle: r.description ?? (r.isActive ? "active" : "inactive"),
      type: "coupon",
      adminPath: `/commerce/coupons/${r.id}`,
    }));
  },
});
