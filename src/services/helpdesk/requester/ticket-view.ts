import type { HelpdeskTicketStatus } from "../../../generated/prisma/enums.js";
import type {
  LinkedTicket,
  RequesterMessageRow,
  RequesterTicketRow,
} from "../../../repositories/helpdesk/requester.repository.js";

/**
 * A ticket and its thread as the requester sees them (#182 C6, D-011 §8.4).
 *
 * The mappers name every field they hand out, so a column added to the
 * conversation later reaches nobody until somebody decides it should. What is
 * never here: a note, `visibility`, `seq` (the count of every message, notes
 * included, which would say how much was written about the requester), an
 * assignee, a department, an operator's address, the priority, the tags.
 */

/** What the requester is told a ticket's status is (`ticketing-product.md` §6). */
export type RequesterStatus = "open" | "awaiting_reply" | "solved" | "closed";

const REQUESTER_STATUS: Readonly<Record<HelpdeskTicketStatus, RequesterStatus>> = {
  NEW: "open",
  OPEN: "open",
  // Waiting on somebody else is the team's business: to the requester it is open.
  ON_HOLD: "open",
  PENDING: "awaiting_reply",
  SOLVED: "solved",
  CLOSED: "closed",
};

export function requesterStatus(status: HelpdeskTicketStatus): RequesterStatus {
  return REQUESTER_STATUS[status];
}

/** The ticket statuses a requester's status filter stands for. */
export function statusesFor(status: RequesterStatus): HelpdeskTicketStatus[] {
  return (Object.keys(REQUESTER_STATUS) as HelpdeskTicketStatus[]).filter(
    (key) => REQUESTER_STATUS[key] === status,
  );
}

export interface RequesterTicketView {
  id: string;
  number: number;
  subject: string;
  status: RequesterStatus;
  organization: { key: string; name: string };
  createdAt: string;
  lastMessageAt: string | null;
  /** The newest message the requester can read (its `seq` in the thread). */
  lastSeq: number;
  /** Messages after the requester's read place. */
  unread: number;
  solvedAt: string | null;
  closedAt: string | null;
  /** The closed ticket this one was opened from, and those opened from this one (#340). */
  followUpOf: TicketLink | null;
  followUps: TicketLink[];
}

export interface TicketLink {
  id: string;
  number: number;
}

/** What a guest's link opens: their ticket, or their chat (#340), which has no number and no subject. */
export type GuestConversationView = Omit<RequesterTicketView, "number" | "subject"> & {
  kind: "ticket" | "chat";
  number: number | null;
  subject: string | null;
};

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

const linkOf = (ticket: LinkedTicket): TicketLink => ({
  id: ticket.conversationId,
  number: ticket.number,
});

/** The fields a ticket and a guest's chat share. */
function threadFields(row: RequesterTicketRow) {
  const readSeq = row.readStates[0]?.readSeq ?? 0;
  return {
    id: row.id,
    organization: { key: row.organization.key, name: row.organization.name },
    createdAt: row.createdAt.toISOString(),
    lastMessageAt: iso(row.lastMessageAt),
    lastSeq: row.lastPublicSeq,
    unread: Math.max(0, row.lastPublicSeq - readSeq),
  };
}

export function toRequesterTicket(
  row: RequesterTicketRow,
  links: { from?: LinkedTicket; next?: readonly LinkedTicket[] },
): RequesterTicketView {
  const ticket = row.ticket!;
  return {
    ...threadFields(row),
    number: ticket.number,
    subject: ticket.subject,
    status: requesterStatus(ticket.status),
    solvedAt: iso(ticket.solvedAt),
    closedAt: iso(ticket.closedAt),
    followUpOf: links.from ? linkOf(links.from) : null,
    followUps: (links.next ?? []).map(linkOf),
  };
}

/** A guest's chat, through the link of the email that told them of an answer: open until it closes. */
export function toGuestChat(row: RequesterTicketRow): GuestConversationView {
  return {
    ...threadFields(row),
    kind: "chat",
    number: null,
    subject: null,
    status: row.isOpen ? "open" : "closed",
    solvedAt: null,
    closedAt: iso(row.closedAt),
    followUpOf: null,
    followUps: [],
  };
}

/** A file attached to a message, as its reader may see it. */
export interface RequesterAttachmentView {
  id: string;
  name: string;
  size: number;
  mime: string;
  /** `available`, or `pending` until the scan clears it; an infected file is never listed. */
  state: "available" | "pending";
}

export interface RequesterMessageView {
  id: string;
  /** Its place in the thread the requester reads: gapless over what they may see. */
  seq: number;
  author: { type: "requester" | "agent" | "system"; name: string | null };
  /** Null once redacted. */
  body: string | null;
  redacted: boolean;
  attachments: RequesterAttachmentView[];
  createdAt: string;
}

export function toRequesterMessage(
  row: RequesterMessageRow,
  agentNames: ReadonlyMap<string, string | null>,
  attachments: readonly RequesterAttachmentView[] = [],
): RequesterMessageView {
  const type =
    row.authorType === "REQUESTER" ? "requester" : row.authorType === "SYSTEM" ? "system" : "agent";
  const name =
    type === "agent" && row.authorUserId ? (agentNames.get(row.authorUserId) ?? null) : null;
  const redacted = row.redactedAt !== null;
  return {
    id: row.id,
    seq: row.publicSeq!,
    author: { type, name },
    body: redacted ? null : row.body,
    redacted,
    attachments: [...attachments],
    createdAt: row.createdAt.toISOString(),
  };
}
