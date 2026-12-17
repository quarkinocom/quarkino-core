import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";

/**
 * Which of these orders, and claim items, does a caller acting in this
 * organisation see the history of? Commerce's answer to the history's question
 * (`TrackedModelDefinition.visibleAmong`): an order carries its organisation,
 * and a claim item belongs to its claim, which is scoped through its order
 * (F-037).
 */
export async function ordersVisibleAmong(
  ids: readonly string[],
  organizationId: string,
): Promise<string[]> {
  const rows = await prisma.order.findMany({
    where: { id: { in: [...ids] }, ...whereForOrg("own_org", organizationId) },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

export async function claimItemsVisibleAmong(
  ids: readonly string[],
  organizationId: string,
): Promise<string[]> {
  const rows = await prisma.claimItem.findMany({
    where: {
      id: { in: [...ids] },
      claim: { order: whereForOrg("own_org", organizationId) },
    },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}
