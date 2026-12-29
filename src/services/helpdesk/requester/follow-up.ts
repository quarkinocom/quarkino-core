import {
  findFollowUps,
  TICKET_SOURCE,
  type RequesterTicketRow,
} from "../../../repositories/helpdesk/requester.repository.js";
import { ConflictError } from "../../../utils/app-error.js";
import { toRequesterTicket, type RequesterTicketView } from "./ticket-view.js";

/**
 * A ticket opened from a closed one (#340, D-011 §4.3 `followUpOfId`).
 *
 * CLOSED is terminal, so a requester with more to say opens a new ticket. Zendesk
 * does the same ("a reply to a closed ticket creates a follow-up") and names the
 * old ticket on the new one. Here the requester's client asks for it: the
 * opening's `source` is `{ type: "ticket", id }`, the closed ticket of theirs.
 *
 * The link is the ticket's own source (`sourceType` / `sourceId`, indexed, as an
 * order's or a form's), not a column of its own: a ticket has one origin, and it
 * is read from both ends. The closed ticket purged by retention, the new one
 * simply names no other.
 */

/** The source of a ticket that follows this one, which must be closed: an open one is replied to. */
export function closedTicketSource(row: RequesterTicketRow): { type: string; id: string } {
  if (row.ticket?.status !== "CLOSED") {
    throw new ConflictError({ messageKey: "helpdesk.follow_up_not_closed" });
  }
  return { type: TICKET_SOURCE, id: row.id };
}

/** These tickets as their requester reads them, each with the ones before and after it. */
export async function requesterTicketViews(
  rows: readonly RequesterTicketRow[],
  userId: string | null,
): Promise<RequesterTicketView[]> {
  if (rows.length === 0) return [];
  const links = await findFollowUps(
    userId !== null ? { userId } : { guestOf: rows[0]!.organizationId },
    rows,
  );
  return rows.map((row) =>
    toRequesterTicket(row, { from: links.from.get(row.id), next: links.next.get(row.id) }),
  );
}

export async function requesterTicketView(
  row: RequesterTicketRow,
  userId: string | null = null,
): Promise<RequesterTicketView> {
  return (await requesterTicketViews([row], userId))[0]!;
}
