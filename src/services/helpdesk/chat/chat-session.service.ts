import type { Prisma } from "../../../generated/prisma/client.js";
import type { HelpdeskMessageRow } from "../../../repositories/helpdesk/message.repository.js";
import { endSession } from "../../../repositories/helpdesk/lifecycle.repository.js";
import { closeConversation } from "../../../repositories/helpdesk/ticket.repository.js";
import {
  closeSessionRange,
  markSessionMissed,
  sessionHadAgentReply,
} from "../../../repositories/helpdesk/widget-api.repository.js";
import { ConflictError } from "../../../utils/app-error.js";
import { appendMessageInTransaction } from "../core/message.service.js";
import { nextChatState, type ChatEndedBy, type ChatState } from "./chat-state.js";

/**
 * Ending a live chat session (#183 D3, D-011 §4.4), in the caller's
 * transaction, which holds the conversation's row and the session's.
 *
 * D1's `nextChatState` decides; this writes what it says, and what the end
 * means for the conversation:
 *
 * 1. an internal event in the thread (`chat_ended`, who ended it), appended
 *    while the conversation still takes messages, so the desk reads it;
 * 2. the session ENDED, its range closed at the conversation's last `seq`, and
 *    `missed` where no agent wrote a public message in it;
 * 3. a conversation with no ticket closes with its chat (`isOpen` false, the
 *    retention clock started), as an erasure closes one (#182 C12). A ticket's
 *    conversation stays as its ticket's status says (C4's).
 *
 * A message after the end is not a reopen here: a closed chat refuses it
 * (`helpdesk.chat_ended`) and the visitor starts a new conversation. The
 * reopen window is D6's.
 *
 * Written for the visitor's end (D3); D6's agent end and idle end call it too.
 */

export interface SessionHeld {
  id: string;
  state: ChatState;
}

export async function endChatSession(
  tx: Prisma.TransactionClient,
  conversation: { id: string; organizationId: string; hasTicket: boolean },
  session: SessionHeld,
  by: ChatEndedBy,
  now: Date = new Date(),
): Promise<HelpdeskMessageRow> {
  const outcome = nextChatState(session.state, { type: "end", by });
  if (outcome.kind !== "change") {
    throw new ConflictError({ messageKey: "helpdesk.chat_ended" });
  }
  const { message } = await appendMessageInTransaction(tx, {
    conversationId: conversation.id,
    kind: "EVENT",
    visibility: "INTERNAL",
    author: { type: "SYSTEM" },
    event: { type: "chat_ended", endedBy: by },
    channel: "widget",
  });
  const ended = await endSession(tx, session.id, session.state, {
    endedBy: by,
    clearAgent: outcome.t.agent === "clear",
    at: now,
  });
  if (!ended) throw new ConflictError({ messageKey: "helpdesk.chat_ended" });
  await closeSessionRange(tx, session.id, conversation.id);
  if (!(await sessionHadAgentReply(tx, conversation.id, session.id))) {
    await markSessionMissed(tx, session.id);
  }
  if (!conversation.hasTicket) await closeConversation(tx, conversation.id, now);
  return message;
}
