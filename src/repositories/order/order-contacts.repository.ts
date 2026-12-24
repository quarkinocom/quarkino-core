import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";

/** The email and phone on each person's newest order of this organisation. */
export async function listOrderContacts(
  userIds: readonly string[],
  organizationId: string,
): Promise<Map<string, { email: string | null; phone: string | null }>> {
  const rows = await prisma.order.findMany({
    where: { userId: { in: [...userIds] }, ...whereForOrg("own_org", organizationId) },
    distinct: ["userId"],
    orderBy: [{ userId: "asc" }, { createdAt: "desc" }],
    select: { userId: true, email: true, shipTo: true },
  });
  return new Map(
    rows.map(({ userId, email, shipTo }) => {
      const phone = (shipTo as { phone?: unknown } | null)?.phone;
      return [userId!, { email, phone: typeof phone === "string" && phone !== "" ? phone : null }];
    }),
  );
}
