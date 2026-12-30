import { prisma } from "../../database/prisma.js";
import { SITE_NAME } from "../../services/helpdesk/core/requester-identity.js";

/**
 * What the helpdesk's stream kinds read (#182 C9, D-011 §5.3–§5.4): who may
 * read a topic, and the committed state a state event carries. Reads only:
 * the realtime layer never writes a helpdesk row, apart from the message's
 * `publishedAt`, which is the message repository's.
 */

/** The fields every operator audience and the requester's audience decide on. */
export interface ConversationAccessRow {
  organizationId: string;
  departmentId: string | null;
  assigneeId: string | null;
  requesterUserId: string | null;
  /** The widget visitor it is with (#183 D3), whom the `thread` audience admits as a principal. */
  requesterVisitorId: string | null;
}

export function findConversationAccess(id: string): Promise<ConversationAccessRow | null> {
  return prisma.helpdeskConversation.findUnique({
    where: { id },
    select: {
      organizationId: true,
      departmentId: true,
      assigneeId: true,
      requesterUserId: true,
      requesterVisitorId: true,
    },
  });
}

/** The organisation a department belongs to; null for no such department. */
export async function findDepartmentOrganization(id: string): Promise<string | null> {
  const row = await prisma.department.findUnique({
    where: { id },
    select: { organizationId: true },
  });
  return row?.organizationId ?? null;
}

/**
 * A conversation as its summary events tell it (`desk.conversation`,
 * `agent.conversation`, `queue.conversation`): committed state, read after the
 * write that changed it. Never the requester's address, phone or IP (§5.4).
 */
export function findConversationSnapshot(id: string) {
  return prisma.helpdeskConversation.findUnique({
    where: { id },
    select: {
      id: true,
      organizationId: true,
      departmentId: true,
      assigneeId: true,
      isOpen: true,
      tags: true,
      lastSeq: true,
      lastPreview: true,
      lastMessageAt: true,
      requesterName: true,
      requesterVisitor: SITE_NAME,
      ticket: { select: { number: true, status: true, priority: true } },
    },
  });
}

export type ConversationSnapshot = NonNullable<
  Awaited<ReturnType<typeof findConversationSnapshot>>
>;

/**
 * An operator's name as the desk shows it: `{ id, firstName, lastName }`,
 * nothing else. Asked only for a staff author, never for a requester (#182 T1).
 */
export function findAuthorName(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, firstName: true, lastName: true },
  });
}
