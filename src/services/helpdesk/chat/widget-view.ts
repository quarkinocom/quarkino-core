import type { VisitorConversationRow } from "../../../repositories/helpdesk/widget-api.repository.js";
import type { WidgetConfig } from "../../../models/helpdesk/widget-config.schemas.js";
import { requesterStatus, type RequesterStatus } from "../requester/ticket-view.js";

/**
 * A widget's conversation as its visitor sees it (#183 D3). The mapper names
 * every field it hands out: never a note, `seq` (which counts the notes), the
 * department, the assignee's id, the requester's address or the account the
 * conversation names. An agent is shown by the name a visitor is shown, and
 * only where the widget shows agents' names.
 */

/** Where a chat is, as the visitor is told: an offer to one agent is still the queue to them. */
export type VisitorChatState = "queued" | "active" | "ended";

export interface VisitorConversationView {
  id: string;
  kind: "chat" | "ticket";
  isOpen: boolean;
  chat: {
    state: VisitorChatState;
    /** Its place in the queue, from 1, while queued and where the widget shows it. */
    queuePosition: number | null;
    agent: { name: string | null } | null;
    endedAt: string | null;
    rating: { up: boolean } | null;
  } | null;
  ticket: { number: number; status: RequesterStatus } | null;
  createdAt: string;
  lastMessageAt: string | null;
  /** The newest message the visitor can read (`seq` in their thread). */
  lastSeq: number;
  unread: number;
}

const iso = (at: Date | null) => at?.toISOString() ?? null;

export function shows(config: WidgetConfig, feature: string): boolean {
  return config.features?.[feature] !== false;
}

export function toVisitorConversation(
  row: VisitorConversationRow,
  extra: { queuePosition: number | null; agentName: string | null; showAgent: boolean },
): VisitorConversationView {
  const session = row.chatSessions[0] ?? null;
  const readSeq = row.readStates[0]?.readSeq ?? 0;
  const state: VisitorChatState | null = session
    ? session.state === "ENDED"
      ? "ended"
      : session.state === "ACTIVE"
        ? "active"
        : "queued"
    : null;
  return {
    id: row.id,
    kind: row.ticket ? "ticket" : "chat",
    isOpen: row.isOpen,
    chat:
      session && state
        ? {
            state,
            queuePosition: state === "queued" ? extra.queuePosition : null,
            agent:
              extra.showAgent && session.agentId && state !== "queued"
                ? { name: extra.agentName }
                : null,
            endedAt: iso(session.endedAt),
            rating: session.ratingUp === null ? null : { up: session.ratingUp },
          }
        : null,
    ticket: row.ticket
      ? { number: row.ticket.number, status: requesterStatus(row.ticket.status) }
      : null,
    createdAt: row.createdAt.toISOString(),
    lastMessageAt: iso(row.lastMessageAt),
    lastSeq: row.lastPublicSeq,
    unread: Math.max(0, row.lastPublicSeq - readSeq),
  };
}
