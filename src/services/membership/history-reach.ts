import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";

/**
 * Which of these memberships does a caller acting in this organisation see the
 * history of? A subscription is scoped through its plan (F-037).
 */
export async function subscriptionsVisibleAmong(
  ids: readonly string[],
  organizationId: string,
): Promise<string[]> {
  const rows = await prisma.subscription.findMany({
    where: { id: { in: [...ids] }, plan: whereForOrg("own_org", organizationId) },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}
