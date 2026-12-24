import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";

/** The contact details of each person's newest submission to this organisation. */
export async function listSubmissionContacts(
  userIds: readonly string[],
  organizationId: string,
): Promise<Map<string, { email: string | null; phone: string | null }>> {
  const rows = await prisma.formSubmission.findMany({
    where: { userId: { in: [...userIds] }, ...whereForOrg("own_org", organizationId) },
    distinct: ["userId"],
    orderBy: [{ userId: "asc" }, { createdAt: "desc" }],
    select: { userId: true, contactEmail: true, contactPhone: true },
  });
  return new Map(
    rows.map((row) => [row.userId!, { email: row.contactEmail, phone: row.contactPhone }]),
  );
}
