import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { HelpdeskAgentStatus } from "../../generated/prisma/enums.js";

/**
 * An operator's helpdesk profile in one organisation (#182 C8, D-011 §5.5):
 * the status they declared, and when routing last handed them a conversation.
 * Whether they are present is never here (Redis, `routing/presence.service.ts`).
 */

type Tx = Prisma.TransactionClient;

const PROFILE_SELECT = {
  userId: true,
  status: true,
  statusChangedAt: true,
  lastAssignedAt: true,
  displayName: true,
} as const;

export type AgentProfileRow = Prisma.HelpdeskAgentProfileGetPayload<{
  select: typeof PROFILE_SELECT;
}>;

export function findAgentProfile(
  organizationId: string,
  userId: string,
): Promise<AgentProfileRow | null> {
  return prisma.helpdeskAgentProfile.findFirst({
    where: { userId, ...whereForOrg("own_org", organizationId) },
    select: PROFILE_SELECT,
  });
}

/** The profiles of these operators in one organisation; one without a row is absent. */
export function findAgentProfiles(
  organizationId: string,
  userIds: readonly string[],
): Promise<AgentProfileRow[]> {
  if (userIds.length === 0) return Promise.resolve([]);
  return prisma.helpdeskAgentProfile.findMany({
    where: { userId: { in: [...userIds] }, ...whereForOrg("own_org", organizationId) },
    select: PROFILE_SELECT,
  });
}

/**
 * Declare a status, creating the profile on the first declaration. The time of
 * the change moves only when the status does, so declaring the same status
 * again keeps when it began. Answers the status before and the row after.
 */
export function writeAgentStatus(
  organizationId: string,
  userId: string,
  status: HelpdeskAgentStatus,
  now: Date,
): Promise<{ before: HelpdeskAgentStatus | null; after: AgentProfileRow }> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ status: HelpdeskAgentStatus }[]>`
      SELECT status FROM helpdesk_agent_profiles
       WHERE organization_id = ${organizationId} AND user_id = ${userId} FOR UPDATE`;
    const before = rows[0]?.status ?? null;
    const after = await tx.helpdeskAgentProfile.upsert({
      where: { organizationId_userId: { organizationId, userId } },
      create: { organizationId, userId, status, statusChangedAt: now },
      update: before === status ? {} : { status, statusChangedAt: now },
      select: PROFILE_SELECT,
    });
    return { before, after };
  });
}

/** Routing handed `userId` a conversation at `at`, in the assignment's transaction. */
export async function touchLastAssigned(
  tx: Tx,
  organizationId: string,
  userId: string,
  at: Date,
): Promise<void> {
  await tx.helpdeskAgentProfile.updateMany({
    where: { organizationId, userId },
    data: { lastAssignedAt: at },
  });
}
