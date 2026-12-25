import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * The widget visitors linked to an account, across every organisation (#183):
 * what a person's copy of their data shows of them. Unscoped for the reason
 * `findConversationsOfRequester` is: it answers the person, not an operator.
 */
export function findVisitorsOfUser(userId: string) {
  return prisma.helpdeskVisitor.findMany({
    where: { userId },
    orderBy: { firstSeenAt: "asc" },
    select: {
      organizationId: true,
      externalId: true,
      name: true,
      email: true,
      phone: true,
      locale: true,
      userAgent: true,
      firstSeenAt: true,
      lastSeenAt: true,
    },
  });
}

/** An operator's live-chat profiles, one per organisation they serve chats in (#183). */
export function findAgentProfilesOfUser(userId: string) {
  return prisma.helpdeskAgentProfile.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: {
      organizationId: true,
      status: true,
      displayName: true,
      maxConcurrentChats: true,
      statusChangedAt: true,
    },
  });
}

/**
 * Store a widget's sealed signing secret, in its own organisation only (#183).
 * Takes the secret box's envelope, never the secret: the repository cannot
 * write a plain one. False when the organisation has no such widget, or it is
 * revoked (#183 D2): a revoked widget verifies nothing again.
 */
export async function storeWidgetJwtSecret(
  organizationId: string,
  widgetId: string,
  sealed: string,
  rotatedAt: Date,
): Promise<boolean> {
  const { count } = await prisma.helpdeskWidget.updateMany({
    where: { id: widgetId, revokedAt: null, ...whereForOrg("own_org", organizationId) },
    data: { jwtSecret: sealed, jwtSecretRotatedAt: rotatedAt },
  });
  return count > 0;
}
