import { prisma } from "../../database/prisma.js";
import { phoneSearchDigits } from "../../utils/phone.js";
import { whereForOrg } from "../authz/scope.js";
import { contactLabel } from "../notifications/record-contact.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";

/** Orders — matches the order number or the contact the order was placed with. */
export const ordersSearchProvider = defineAdminSearchProvider({
  key: "orders",
  order: 30,
  label: "Orders",
  type: "order",
  capability: "orders:manage",
  feature: "checkout",
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    const rows = await prisma.order.findMany({
      where: {
        ...whereForOrg("own_org", ctx.organizationId),
        OR: [
          { orderNumber: { contains: query, mode: "insensitive" } },
          { email: { contains: query, mode: "insensitive" } },
          { phone: { contains: query } },
          ...phoneSearchDigits(query).map((digits) => ({ phone: { contains: digits } })),
        ],
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, orderNumber: true, email: true, phone: true, stateKey: true },
    });
    return rows.map((r) => ({
      id: r.id,
      title: r.orderNumber,
      subtitle: `${contactLabel(r)} · ${r.stateKey}`,
      type: "order",
      adminPath: `/commerce/orders/${r.id}`,
    }));
  },
});
