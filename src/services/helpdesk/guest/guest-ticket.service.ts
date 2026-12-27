import { randomUUID } from "node:crypto";
import {
  findConversationOfGuest,
  findGuestConversationForLink,
  type RequesterTicketRow,
} from "../../../repositories/helpdesk/requester.repository.js";
import { findVisitorStanding } from "../../../repositories/helpdesk/visitor.repository.js";
import type { VisitorKey } from "../../../repositories/helpdesk/widget-api.repository.js";
import { ForbiddenError, NotFoundError } from "../../../utils/app-error.js";
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";
import { mintAttachmentLink } from "../requester/attachments.service.js";
import { openPortalTicket, PORTAL_CHANNEL } from "../requester/opener.js";
import { closedTicketSource, requesterTicketView } from "../requester/follow-up.js";
import {
  receiptAsRequester,
  replyAsRequester,
  requesterMessageOf,
  threadOf,
  type RequesterReplyInput,
  type ThreadWindow,
} from "../requester/thread.service.js";
import { toGuestChat, type GuestConversationView } from "../requester/ticket-view.js";
import { writeInChat } from "../chat/chat-message.service.js";
import { visitorBanned } from "../chat/visitor-bans.js";
import {
  guestLinkInvalid,
  issueGuestLink,
  resolveGuestToken,
  type GuestAccess,
} from "./guest-link.service.js";

/**
 * A guest's ticket (#182 C6, `ticketing-technical.md` §5.2): somebody with an
 * address and no account opens a ticket, is emailed a link, and through it
 * reads and answers that one ticket.
 *
 * ## What a guest is, and is not
 *
 * The conversation names the address they gave and no account, even where an
 * account has that address: an address typed into a public form proves
 * nothing, and filing the ticket under that account would let anybody write
 * into somebody else's support history. The link, emailed to the address, is
 * what proves they hold it. This is the guest gap C12 owns: such a
 * conversation is not reached by an account's export or erasure.
 *
 * ## A guest's chat (#340)
 *
 * The email that tells an away guest their chat was answered carries the same
 * link, and the same routes then serve the chat: `kind: "chat"`, with no number
 * and no subject. A message is written as the widget writes one
 * (`writeInChat`): an ended chat goes on within its reopen window, and past it
 * is 409 `helpdesk.chat_ended`. The link stands beside the visitor's own token,
 * so a ban or a revocation of the visitor closes it too.
 *
 * ## One answer to the opener
 *
 * Opening answers 202 with nothing in it, whatever the address is: it never
 * says whether the address has an account, and a retry with the same key
 * opens nothing and sends nothing.
 */

/** Whether an organisation takes tickets from visitors without an account. */
export const GUEST_TICKETS_SETTING = "helpdesk_guest_tickets_enabled";

export interface GuestOpening {
  name: string;
  email: string;
  subject: string;
  body: string;
  /** The guest's UUID for this request; without one, every request opens its own. */
  clientMessageId?: string;
  locale: string | null;
  /** The closed ticket this one follows (#340), which the guest's link in `token` must open. */
  source?: { type: "ticket"; id: string };
  token?: string;
}

/**
 * The closed ticket a guest opens this one from: only the one their link opens.
 * The new ticket is that ticket's requester's, in its organisation, at the
 * address the link was sent to, so the name and the address in the body are not
 * read: a link holder could otherwise tie a stranger's address to the thread.
 */
async function followedBy(input: GuestOpening) {
  if (!input.source) return null;
  const { row } = await loadGuestConversation(input.token);
  if (row.id !== input.source.id || !row.ticket) {
    throw new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
  }
  const source = closedTicketSource(row);
  const guest = await findGuestConversationForLink(row.id);
  if (!guest?.requesterEmail) throw guestLinkInvalid();
  return {
    source,
    organizationId: guest.organizationId,
    name: guest.requesterName,
    email: guest.requesterEmail,
  };
}

/**
 * Open a guest's ticket in the organisation the request names (its storefront
 * key, else the root), and email the guest their link. Refused when the
 * organisation has switched guest tickets off. With `source`, the ticket follows
 * a closed one of theirs ({@link followedBy}).
 */
export async function openGuestTicket(input: GuestOpening, storefront: string): Promise<void> {
  const followed = await followedBy(input);
  const organizationId = followed?.organizationId ?? storefront;
  const enabled = await resolveSettingValue(
    GUEST_TICKETS_SETTING,
    organizationById(organizationId),
  );
  if (enabled === false) {
    throw new ForbiddenError({ messageKey: "helpdesk.guest_tickets_off" });
  }
  const opened = await openPortalTicket({
    conversation: {
      organizationId,
      requesterUserId: null,
      requesterName: followed ? followed.name : input.name.trim(),
      requesterEmail: followed ? followed.email : input.email.trim(),
      requesterPhone: null,
      requesterLocale: input.locale,
    },
    author: { type: "REQUESTER" },
    subject: input.subject,
    body: input.body,
    clientMessageId: input.clientMessageId ?? randomUUID(),
    ...(followed ? { source: followed.source } : {}),
  });
  // A retry of an opening already made sends nothing: the first email holds the link.
  if (opened.kind === "opened") await issueGuestLink(opened.conversationId);
}

/** What the guest's token opens, or the one 401 (an unknown, revoked or expired link). */
async function loadGuestConversation(
  token: string | undefined,
): Promise<{ access: GuestAccess; row: RequesterTicketRow }> {
  const access = await resolveGuestToken(token);
  const row = await findConversationOfGuest(access.organizationId, access.conversationId);
  // A conversation that became an account's (a later link of identity) is no
  // longer the guest's to read: the same answer as a dead link.
  if (!row) throw guestLinkInvalid();
  // A chat is the visitor's too: one who may no longer reach it by the widget
  // does not by the link. A ticket is answered by mail, whatever the visitor.
  if (!row.ticket && row.requesterVisitorId) await visitorOf(row);
  return { access, row };
}

/** The visitor a guest's chat is with, as the widget keys its reads; the one 401 once banned or revoked. */
async function visitorOf(row: RequesterTicketRow): Promise<VisitorKey> {
  const visitorId = row.requesterVisitorId!;
  const visitor = await findVisitorStanding(visitorId);
  if (!visitor || visitor.revokedAt !== null || (await visitorBanned(visitorId))) {
    throw guestLinkInvalid();
  }
  return {
    organizationId: row.organizationId,
    widgetId: visitor.widgetId ?? "",
    visitorId,
    userId: null,
  };
}

export async function getGuestTicket(token: string | undefined): Promise<GuestConversationView> {
  const { row } = await loadGuestConversation(token);
  return row.ticket ? { kind: "ticket", ...(await requesterTicketView(row)) } : toGuestChat(row);
}

export async function listGuestMessages(token: string | undefined, window: ThreadWindow) {
  return threadOf((await loadGuestConversation(token)).row, window);
}

export async function replyAsGuest(token: string | undefined, input: RequesterReplyInput) {
  const { row } = await loadGuestConversation(token);
  // A guest has no upload door (yet): a reply carries words only.
  const wordsOnly = { ...input, attachmentIds: [] };
  const author = { type: "REQUESTER" } as const;
  if (!row.ticket) {
    const written = await writeInChat({
      conversation: row,
      visitor: row.requesterVisitorId ? await visitorOf(row) : null,
      author,
      input: wordsOnly,
      channel: PORTAL_CHANNEL,
    });
    if (written.kind !== "ticket") {
      const message = await requesterMessageOf(row, written.message.id);
      return { message: message!, created: written.kind === "sent" };
    }
  }
  return replyAsRequester(row, author, wordsOnly, PORTAL_CHANNEL);
}

export async function markGuestTicketRead(token: string | undefined, readSeq: number) {
  return { readSeq: await receiptAsRequester((await loadGuestConversation(token)).row, readSeq) };
}

export async function linkToGuestAttachment(token: string | undefined, assetId: string) {
  const { access } = await loadGuestConversation(token);
  return mintAttachmentLink({ guestLinkId: access.linkId }, assetId);
}
