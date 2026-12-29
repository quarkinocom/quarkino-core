import { isUniqueViolation } from "../../../database/unique-violation.js";
import {
  findIntakeConversation,
  inIntakeTransaction,
  insertIntakeConversation,
  type IntakeConversationData,
} from "../../../repositories/helpdesk/intake.repository.js";
import { raiseRequesterReadState } from "../../../repositories/helpdesk/requester.repository.js";
import { ConflictError } from "../../../utils/app-error.js";
import { appendMessageInTransaction, type AppendAuthor } from "../core/message.service.js";
import { noticeTicketOpened } from "../notify/dispatcher.js";
import { publishAndMark } from "../realtime/republish.js";
import { openTicket } from "../ticket/ticket.service.js";

/**
 * A requester opens a ticket on the portal (#182 C6): a signed-in person, or
 * a guest. The same three rows in one transaction as C7's intake (the
 * conversation, the requester's first public message, the ticket), through
 * C3's append and C4's `openTicket`, and the same key: the request's
 * `clientMessageId` as the conversation's `externalThreadId` on the `portal`
 * channel, so a retry opens nothing new.
 *
 * C7's `openFromSource` is private to its intake file; this is its twin for a
 * ticket that has no source, and it is kept beside the requester routes
 * rather than widening C7's file. The order's "contact the seller" goes
 * through C7's `ticketFromOrderContact`, which has a source.
 */

export const PORTAL_CHANNEL = "portal";

export interface PortalOpening {
  conversation: Omit<IntakeConversationData, "channel" | "externalThreadId">;
  author: Extract<AppendAuthor, { type: "REQUESTER" }>;
  subject: string;
  body: string;
  clientMessageId: string;
  /** The closed ticket it follows (#340, `follow-up.ts`); absent, it has no source. */
  source?: { type: string; id: string };
}

export type PortalOpened =
  { kind: "opened"; conversationId: string } | { kind: "existing"; conversationId: string };

/**
 * Open the ticket, or find the one this key already opened. Another
 * requester's conversation under the same key is refused as taken, never
 * handed back (the rule C7 and C3 hold).
 */
export async function openPortalTicket(opening: PortalOpening): Promise<PortalOpened> {
  const { organizationId } = opening.conversation;
  const key = opening.clientMessageId;
  const existing = async (): Promise<PortalOpened | null> => {
    const found = await findIntakeConversation(organizationId, PORTAL_CHANNEL, key);
    if (!found) return null;
    if (found.requesterUserId !== opening.conversation.requesterUserId) {
      throw new ConflictError({ messageKey: "helpdesk.message_id_taken" });
    }
    return { kind: "existing", conversationId: found.id };
  };
  const already = await existing();
  if (already) return already;

  let opened: Awaited<ReturnType<typeof openInOneTransaction>>;
  try {
    opened = await openInOneTransaction(opening);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const winner = await existing();
      if (winner) return winner;
    }
    throw error;
  }
  await publishAndMark(opened.message);
  await noticeTicketOpened(opened.conversationId);
  return { kind: "opened", conversationId: opened.conversationId };
}

function openInOneTransaction(opening: PortalOpening) {
  return inIntakeTransaction(async (tx) => {
    const conversation = await insertIntakeConversation(tx, {
      ...opening.conversation,
      channel: PORTAL_CHANNEL,
      externalThreadId: opening.clientMessageId,
    });
    const { message } = await appendMessageInTransaction(tx, {
      conversationId: conversation.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: opening.author,
      body: opening.body,
      channel: PORTAL_CHANNEL,
      clientMessageId: opening.clientMessageId,
    });
    await openTicket(tx, {
      conversationId: conversation.id,
      organizationId: opening.conversation.organizationId,
      subject: opening.subject,
      ...(opening.source ? { source: opening.source } : {}),
    });
    // The requester has read what they wrote.
    await raiseRequesterReadState(conversation.id, message.publicSeq!, tx);
    return { conversationId: conversation.id, message };
  });
}
