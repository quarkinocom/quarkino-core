import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";

/** Which of these entries does a caller acting in this organisation see the history of? */
export async function entriesVisibleAmong(
  ids: readonly string[],
  organizationId: string,
): Promise<string[]> {
  const rows = await prisma.entry.findMany({
    where: { id: { in: [...ids] }, ...whereForOrg("own_org", organizationId) },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}
