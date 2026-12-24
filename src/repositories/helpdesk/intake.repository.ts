import { whereForOrg } from "../../services/authz/scope.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Conversations opened from somewhere else (#182 C7): a form's submission, an
 * order's "contact the seller". Each is opened with its first message and its
 * ticket in one transaction, which this file starts; what it writes in it is
 * the conversation row, and the rest is the message service's and the ticket
 * service's, in the same transaction.
 *
 * What it came from is the conversation's `(organizationId, channel,
 * externalThreadId)`, unique: a second opening for the same source loses at
 * the index and finds the first, so a source opens one conversation however
 * often it is delivered, and in parallel too.
 */

/** Long enough for an opener queued behind others on the organisation's ticket counter. */
const INTAKE_TX = { maxWait: 10_000, timeout: 10_000 } as const;

/** Run `work` in one transaction: the conversation, its first message and its ticket. */
export function inIntakeTransaction<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(work, INTAKE_TX);
}

export interface IntakeConversationData {
  organizationId: string;
  channel: string;
  /** The source's key in the channel: what makes the opening idempotent. */
  externalThreadId: string;
  requesterUserId: string | null;
  requesterName: string | null;
  /** A guest's only; an account is answered through the account. */
  requesterEmail: string | null;
  requesterPhone: string | null;
  requesterLocale: string | null;
}

/** Insert the conversation. A second one for the same source throws P2002. */
export function insertIntakeConversation(
  tx: Prisma.TransactionClient,
  data: IntakeConversationData,
) {
  return tx.helpdeskConversation.create({ data, select: { id: true } });
}

/** The conversation already opened for this source, with its ticket, or null. */
export function findIntakeConversation(
  organizationId: string,
  channel: string,
  externalThreadId: string,
) {
  return prisma.helpdeskConversation.findUnique({
    where: {
      organizationId_channel_externalThreadId: { organizationId, channel, externalThreadId },
      ...whereForOrg("own_org", organizationId),
    },
    select: { id: true, requesterUserId: true, ticket: { select: { number: true } } },
  });
}
