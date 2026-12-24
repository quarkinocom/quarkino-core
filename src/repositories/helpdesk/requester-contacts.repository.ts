import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";

/** The contact details each person's newest conversation with this organisation holds. */
export async function listRequesterContacts(
  userIds: readonly string[],
  organizationId: string,
): Promise<Map<string, { email: string | null; phone: string | null }>> {
  const rows = await prisma.helpdeskConversation.findMany({
    where: { requesterUserId: { in: [...userIds] }, ...whereForOrg("own_org", organizationId) },
    distinct: ["requesterUserId"],
    orderBy: [{ requesterUserId: "asc" }, { createdAt: "desc" }],
    select: { requesterUserId: true, requesterEmail: true, requesterPhone: true },
  });
  return new Map(
    rows.map((row) => [
      row.requesterUserId!,
      { email: row.requesterEmail, phone: row.requesterPhone },
    ]),
  );
}
