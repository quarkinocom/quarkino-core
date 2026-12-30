import { prisma } from "../../database/prisma.js";
import { requesterNameForAll, SITE_NAME } from "../../services/helpdesk/core/requester-identity.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * The helpdesk's canned replies (#182 C11). Every read and write is narrowed
 * to one organisation first: a reply of another organisation is not found,
 * whatever its id. Who of that organisation may see which reply is the
 * service's predicate, ANDed in by the caller (`cannedVisibleWhere`).
 */

const SELECT = {
  id: true,
  organizationId: true,
  ownerUserId: true,
  departmentId: true,
  shortcut: true,
  title: true,
  body: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.HelpdeskCannedReplySelect;

export type CannedReplyRow = Prisma.HelpdeskCannedReplyGetPayload<{ select: typeof SELECT }>;

/** One page of the organisation's replies the predicate lets through, and their count. */
export async function listCannedReplies(
  organizationId: string,
  visible: Prisma.HelpdeskCannedReplyWhereInput,
  extra: Prisma.HelpdeskCannedReplyWhereInput,
  orderBy: Prisma.HelpdeskCannedReplyOrderByWithRelationInput[],
  page: { skip: number; take: number },
): Promise<{ rows: CannedReplyRow[]; total: number }> {
  // One `where` for the rows and the count (`docs/list-contract.md`).
  const where: Prisma.HelpdeskCannedReplyWhereInput = {
    AND: [whereForOrg("own_org", organizationId), visible, extra],
  };
  const [rows, total] = await prisma.$transaction([
    prisma.helpdeskCannedReply.findMany({ where, orderBy, ...page, select: SELECT }),
    prisma.helpdeskCannedReply.count({ where }),
  ]);
  return { rows, total };
}

/** One of the organisation's replies the predicate lets through, or null. */
export function findCannedReply(
  organizationId: string,
  id: string,
  visible: Prisma.HelpdeskCannedReplyWhereInput,
): Promise<CannedReplyRow | null> {
  return prisma.helpdeskCannedReply.findFirst({
    where: { AND: [{ id, ...whereForOrg("own_org", organizationId) }, visible] },
    select: SELECT,
  });
}

/** Whether the department is one of the organisation's active teams. */
export async function isActiveDepartmentOf(
  organizationId: string,
  departmentId: string,
): Promise<boolean> {
  const row = await prisma.department.findFirst({
    where: { id: departmentId, isActive: true, ...whereForOrg("own_org", organizationId) },
    select: { id: true },
  });
  return row !== null;
}

export interface CannedReplyData {
  organizationId: string;
  ownerUserId: string | null;
  departmentId: string | null;
  shortcut: string;
  title: string;
  body: Record<string, string>;
  createdById: string;
}

/** Insert a reply. A shortcut already taken is a unique violation, the caller's to answer. */
export function insertCannedReply(data: CannedReplyData): Promise<CannedReplyRow> {
  return prisma.helpdeskCannedReply.create({ data, select: SELECT });
}

/** Change a reply of the organisation. A shortcut already taken is a unique violation. */
export function updateCannedReply(
  organizationId: string,
  id: string,
  data: Partial<Pick<CannedReplyData, "departmentId" | "shortcut" | "title" | "body">>,
): Promise<CannedReplyRow> {
  // `update` takes a unique key only; the organisation is checked by the
  // caller's read, and repeated here so the write cannot land elsewhere.
  return prisma.helpdeskCannedReply
    .updateMany({ where: { id, ...whereForOrg("own_org", organizationId) }, data })
    .then(() =>
      prisma.helpdeskCannedReply.findFirstOrThrow({
        where: { id, ...whereForOrg("own_org", organizationId) },
        select: SELECT,
      }),
    );
}

/** Delete a reply of the organisation. The number deleted: 0 or 1. */
export async function deleteCannedReply(organizationId: string, id: string): Promise<number> {
  const { count } = await prisma.helpdeskCannedReply.deleteMany({
    where: { id, ...whereForOrg("own_org", organizationId) },
  });
  return count;
}

/**
 * What a canned reply's placeholders are filled from (#182 C11): the name the
 * conversation holds for its requester, or its site gave (never an account's profile), its
 * ticket's number, and the acting operator's own name.
 */
export async function findFillContext(
  organizationId: string,
  conversationId: string,
  agentUserId: string,
): Promise<{
  requesterName: string | null;
  ticketNumber: number | null;
  agent: { firstName: string | null; lastName: string | null } | null;
} | null> {
  const [conversation, agent] = await Promise.all([
    prisma.helpdeskConversation.findFirst({
      where: { id: conversationId, ...whereForOrg("own_org", organizationId) },
      select: {
        requesterName: true,
        requesterVisitor: SITE_NAME,
        ticket: { select: { number: true } },
      },
    }),
    prisma.user.findUnique({
      where: { id: agentUserId },
      select: { firstName: true, lastName: true },
    }),
  ]);
  if (!conversation) return null;
  return {
    requesterName: requesterNameForAll(conversation),
    ticketNumber: conversation.ticket?.number ?? null,
    agent,
  };
}
