import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";

/** The one read the helpdesk's domain events need beyond the write they ride (#182 C11). */

/** Whether the conversation has a ticket in its organisation, in the write's transaction. */
export async function hasTicket(
  tx: Pick<Prisma.TransactionClient, "helpdeskTicket">,
  organizationId: string,
  conversationId: string,
): Promise<boolean> {
  const row = await tx.helpdeskTicket.findFirst({
    where: { AND: [whereForOrg("own_org", organizationId), { conversationId }] },
    select: { conversationId: true },
  });
  return row !== null;
}
