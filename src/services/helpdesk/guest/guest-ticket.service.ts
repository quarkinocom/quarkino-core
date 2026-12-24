import { randomUUID } from "node:crypto";
import {
  findTicketOfGuest,
  type RequesterTicketRow,
} from "../../../repositories/helpdesk/requester.repository.js";
import { ForbiddenError } from "../../../utils/app-error.js";
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";
import { mintAttachmentLink } from "../requester/attachments.service.js";
import { openPortalTicket } from "../requester/opener.js";
import {
  receiptAsRequester,
  replyAsRequester,
  threadOf,
  type RequesterReplyInput,
  type ThreadWindow,
} from "../requester/thread.service.js";
import { toRequesterTicket, type RequesterTicketView } from "../requester/ticket-view.js";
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
}

/**
 * Open a guest's ticket in the organisation the request names (its storefront
 * key, else the root), and email the guest their link. Refused when the
 * organisation has switched guest tickets off.
 */
export async function openGuestTicket(input: GuestOpening, organizationId: string): Promise<void> {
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
      requesterName: input.name.trim(),
      requesterEmail: input.email.trim(),
      requesterPhone: null,
      requesterLocale: input.locale,
    },
    author: { type: "REQUESTER" },
    subject: input.subject,
    body: input.body,
    clientMessageId: input.clientMessageId ?? randomUUID(),
  });
  // A retry of an opening already made sends nothing: the first email holds the link.
  if (opened.kind === "opened") await issueGuestLink(opened.conversationId);
}

/** The ticket the guest's token opens, or the one 401 (an unknown, revoked or expired link). */
async function loadGuestTicket(
  token: string | undefined,
): Promise<{ access: GuestAccess; row: RequesterTicketRow }> {
  const access = await resolveGuestToken(token);
  const row = await findTicketOfGuest(access.organizationId, access.conversationId);
  // A conversation that became an account's (a later link of identity) is no
  // longer the guest's to read: the same answer as a dead link.
  if (!row) throw guestLinkInvalid();
  return { access, row };
}

export async function getGuestTicket(token: string | undefined): Promise<RequesterTicketView> {
  return toRequesterTicket((await loadGuestTicket(token)).row);
}

export async function listGuestMessages(token: string | undefined, window: ThreadWindow) {
  return threadOf((await loadGuestTicket(token)).row, window);
}

export async function replyAsGuest(token: string | undefined, input: RequesterReplyInput) {
  const { row } = await loadGuestTicket(token);
  // A guest has no upload door (yet): a reply carries words only.
  return replyAsRequester(row, { type: "REQUESTER" }, { ...input, attachmentIds: [] }, "portal");
}

export async function markGuestTicketRead(token: string | undefined, readSeq: number) {
  return { readSeq: await receiptAsRequester((await loadGuestTicket(token)).row, readSeq) };
}

export async function linkToGuestAttachment(token: string | undefined, assetId: string) {
  const { access } = await loadGuestTicket(token);
  return mintAttachmentLink({ guestLinkId: access.linkId }, assetId);
}
