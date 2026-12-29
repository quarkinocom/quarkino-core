import {
  findRequesterIdentity,
  findTicketOfUser,
  listTicketsOfUser,
  raiseRequesterReadState,
  type RequesterTicketRow,
} from "../../../repositories/helpdesk/requester.repository.js";
import { NotFoundError } from "../../../utils/app-error.js";
import { pageMeta, resolvePage, type PageRequest } from "../../../utils/pagination.js";
import { findBuyersOrder } from "../../organization/order-references.js";
import { ticketFromOrderContact } from "../ticket/intake.service.js";
import { closedTicketSource, requesterTicketView, requesterTicketViews } from "./follow-up.js";
import { openPortalTicket } from "./opener.js";
import {
  receiptAsRequester,
  replyAsRequester,
  solveAsRequester,
  threadOf,
  type RequesterReplyInput,
  type ThreadWindow,
} from "./thread.service.js";
import { statusesFor, type RequesterStatus, type RequesterTicketView } from "./ticket-view.js";
import {
  mintAttachmentLink,
  uploadConversationFile,
  type ConversationUpload,
} from "./attachments.service.js";

/**
 * A signed-in requester's own tickets (#182 C6, `/me/helpdesk`).
 *
 * **Theirs, in whichever organisation.** A ticket is reached only when its
 * conversation's `requesterUserId` is the caller, across every organisation
 * they wrote to (D-011 §8.4): a person's own ticket is theirs whichever shop it
 * was with, and the list says which. Somebody else's ticket and one that does
 * not exist are the same 404, with the same body.
 *
 * **Always an account.** A ticket opened here carries `requesterUserId`, never
 * only an address, so an account's export and erasure reach it (the guest gap
 * of C12 is not widened).
 */

export interface SignedInRequester {
  userId: string;
  /** The language the request was made in. */
  locale: string | null;
}

/** What the conversation records the requester as called: their account's name, as now. */
async function nameOf(userId: string): Promise<string | null> {
  const identity = await findRequesterIdentity(userId);
  return [identity?.firstName, identity?.lastName].filter(Boolean).join(" ") || null;
}

const NOT_FOUND = () => new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });

/** The caller's ticket, or the one 404 for a missing one and somebody else's alike. */
export async function loadMyTicket(userId: string, id: string): Promise<RequesterTicketRow> {
  const row = await findTicketOfUser(userId, id);
  if (!row) throw NOT_FOUND();
  return row;
}

export async function listMyTickets(
  userId: string,
  query: PageRequest & { status?: RequesterStatus },
) {
  const page = resolvePage(query);
  const { rows, total } = await listTicketsOfUser(
    userId,
    query.status ? statusesFor(query.status) : null,
    page,
  );
  return { items: await requesterTicketViews(rows, userId), ...pageMeta(total, page) };
}

export async function getMyTicket(userId: string, id: string): Promise<RequesterTicketView> {
  return requesterTicketView(await loadMyTicket(userId, id), userId);
}

export interface OpenMyTicketInput {
  subject: string;
  body: string;
  clientMessageId: string;
  /**
   * "Contact the seller": the order the ticket is about; or the closed ticket it
   * follows (#340). Either must be the caller's.
   */
  source?: { type: "order" | "ticket"; id: string };
}

/**
 * Open a ticket. With an order as its source, in the order's organisation,
 * through C7's `ticketFromOrderContact`, once the order is the caller's
 * (another person's order is the same 404 as a missing one: the order's own
 * `order.not_found`, through the kernel's order port). With a closed ticket of
 * theirs as its source, in that ticket's organisation, linked to it; one that is
 * not closed is 409 `helpdesk.follow_up_not_closed`. Otherwise in the
 * organisation the request names by its storefront key, else the root.
 */
export async function openMyTicket(
  requester: SignedInRequester,
  input: OpenMyTicketInput,
  storefrontOrganizationId: string,
): Promise<{ ticket: RequesterTicketView; created: boolean }> {
  let conversationId: string;
  let created: boolean;
  const name = await nameOf(requester.userId);
  if (input.source?.type === "order") {
    const order = await findBuyersOrder(input.source.id, requester.userId);
    if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
    const result = await ticketFromOrderContact({
      organizationId: order.organizationId,
      orderId: order.id,
      requesterUserId: requester.userId,
      requesterName: name,
      requesterLocale: requester.locale,
      subject: input.subject,
      body: input.body,
      clientMessageId: input.clientMessageId,
    });
    if (result.kind === "skipped") throw NOT_FOUND();
    conversationId = result.conversationId;
    created = result.kind === "opened";
    // The requester has read what they wrote.
    if (created) await raiseRequesterReadState(conversationId, 1);
  } else {
    const followed = input.source ? await loadMyTicket(requester.userId, input.source.id) : null;
    const result = await openPortalTicket({
      ...(followed ? { source: closedTicketSource(followed) } : {}),
      conversation: {
        organizationId: followed?.organizationId ?? storefrontOrganizationId,
        requesterUserId: requester.userId,
        requesterName: name,
        requesterEmail: null,
        requesterPhone: null,
        requesterLocale: requester.locale,
      },
      author: { type: "REQUESTER", userId: requester.userId },
      subject: input.subject,
      body: input.body,
      clientMessageId: input.clientMessageId,
    });
    conversationId = result.conversationId;
    created = result.kind === "opened";
  }
  return { ticket: await getMyTicket(requester.userId, conversationId), created };
}

export async function listMyMessages(userId: string, id: string, window: ThreadWindow) {
  return threadOf(await loadMyTicket(userId, id), window);
}

export async function replyToMyTicket(userId: string, id: string, input: RequesterReplyInput) {
  return replyAsRequester(
    await loadMyTicket(userId, id),
    { type: "REQUESTER", userId },
    input,
    "portal",
  );
}

export async function markMyTicketRead(userId: string, id: string, readSeq: number) {
  return { readSeq: await receiptAsRequester(await loadMyTicket(userId, id), readSeq) };
}

export async function solveMyTicket(userId: string, id: string): Promise<RequesterTicketView> {
  await solveAsRequester(await loadMyTicket(userId, id));
  return getMyTicket(userId, id);
}

export async function uploadToMyTicket(userId: string, id: string, file: ConversationUpload) {
  return uploadConversationFile(await loadMyTicket(userId, id), userId, file);
}

export function linkToMyAttachment(userId: string, assetId: string) {
  return mintAttachmentLink({ userId }, assetId);
}
