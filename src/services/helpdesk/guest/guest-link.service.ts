import {
  findLiveGuestLink,
  insertGuestLink,
  replaceGuestLink,
  revokeGuestLink,
  revokeOlderGuestLinks,
  revokeConversationGuestLinks,
  revokeGuestLinksOfAddress,
  touchGuestLink,
} from "../../../repositories/helpdesk/guest-link.repository.js";
import { findGuestConversationForLink } from "../../../repositories/helpdesk/requester.repository.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../../utils/crypto.js";
import { UnauthorizedError } from "../../../utils/app-error.js";
import { notify } from "../../notifications/notify.js";
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";
import { getStorefrontUrl } from "../../settings/storefront-url.js";
import { spendRecipient } from "../notify/recipient-limit.js";
import { TICKET_RECEIVED_EVENT } from "./events.js";

/**
 * A guest's link to the one conversation they opened (#182 C6,
 * `ticketing-technical.md` §2.12, after `OrganizationInvitation`).
 *
 * ## The token is a credential
 *
 * 48 random bytes, base64url. Only its SHA-256 is stored; the token itself
 * exists in the email that carries it and nowhere else this side. The email's
 * link puts it in the URL **fragment** (`/support/t#<token>`), which a browser
 * never sends to a server, so no proxy or access log sees it. The page reads
 * the fragment and sends it as the `X-Helpdesk-Guest` header, which the request
 * logger censors (`log-redact.ts`).
 *
 * ## One answer for every refusal
 *
 * An unknown token, a revoked one and an expired one are the same 401
 * `helpdesk.guest_link_invalid`, so the route cannot be asked which it was.
 *
 * ## Who calls what
 *
 * - The guest intake issues the first link (`issueGuestLink`).
 * - The operator's "send a new link" and "revoke" (C5b, `POST
 *   /admin/helpdesk/tickets/{id}/guest-link`) call `issueGuestLink` and
 *   `revokeGuestLinks`: a new link revokes every older one of the conversation.
 * - A guest's erasure (C12) calls `revokeGuestLinksForAddress`; the model's
 *   own erasure (`erase: "delete"`, by the address) deletes them as well.
 */

/** The setting holding a link's lifetime in days. */
export const GUEST_LINK_DAYS_SETTING = "helpdesk_guest_link_days";
const GUEST_LINK_DAYS_DEFAULT = 30;
/** The storefront page that reads the fragment. */
export const GUEST_TICKET_PATH = "/support/t";
/** The header a guest presents the token in. */
export const GUEST_TOKEN_HEADER = "x-helpdesk-guest";
/** A token is 64 characters; anything far longer is refused before it is hashed. */
const TOKEN_MAX = 256;
/** A reading guest stamps `lastUsedAt` at most once a minute. */
const TOUCH_EVERY_MS = 60_000;

/** How many days a new link opens its conversation, as set, held to 1..365. */
export async function guestLinkDays(): Promise<number> {
  const raw = await resolveSettingValue(GUEST_LINK_DAYS_SETTING);
  const days = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : NaN;
  if (Number.isNaN(days)) return GUEST_LINK_DAYS_DEFAULT;
  return Math.min(365, Math.max(1, days));
}

export interface IssuedGuestLink {
  linkId: string;
  expiresAt: Date;
}

/**
 * Issue a new link to a guest's conversation and email it to the guest's
 * address; every older link of the conversation is revoked in the same
 * transaction. Null when the conversation is not a guest's ticket (an
 * account's, or one with no address), which is the caller's 404, and when the
 * address has had its five helpdesk emails today (`RECIPIENT_DAILY`; nothing
 * minted, nothing sent).
 *
 * The token is returned to nobody: it goes in the email and is gone.
 */
export async function issueGuestLink(
  conversationId: string,
  now: Date = new Date(),
): Promise<IssuedGuestLink | null> {
  const conversation = await findGuestConversationForLink(conversationId);
  if (!conversation?.requesterEmail || !conversation.ticket) return null;
  // The recipient's daily count of helpdesk emails nobody signed for (#183 D3
  // review): over it, no link is minted and nothing is sent; the ticket stands.
  if (!(await spendRecipient(conversation.requesterEmail)).allowed) return null;

  const token = generateOpaqueToken();
  const days = await guestLinkDays();
  const link = await replaceGuestLink(
    {
      organizationId: conversation.organizationId,
      conversationId: conversation.id,
      tokenHash: hashOpaqueToken(token),
      email: conversation.requesterEmail,
      expiresAt: new Date(now.getTime() + days * 86_400_000),
    },
    now,
  );

  const storefront = await getStorefrontUrl(organizationById(conversation.organizationId));
  await notify(
    TICKET_RECEIVED_EVENT,
    {
      ticketNumber: String(conversation.ticket.number),
      // No subject: it is what the guest typed, and the address is unproved
      // (#183 D3 review). The email carries the number and the link only.
      ticketUrl: `${storefront}${GUEST_TICKET_PATH}#${token}`,
      linkDays: String(days),
      organizationId: conversation.organizationId,
    },
    {
      // The link goes by email only: the event's inbox row is an account's (#182 C10).
      onlyKinds: ["email"],
      // The address is the conversation's, read here: never one a request posted.
      anonymous: {
        address: conversation.requesterEmail,
        originType: "helpdesk_conversation",
        originId: conversation.id,
        ...(conversation.requesterLocale ? { locale: conversation.requesterLocale } : {}),
      },
    },
  );
  return { linkId: link.id, expiresAt: link.expiresAt };
}

/** A link minted for an email not sent yet: what the email carries, and the row to settle. */
export interface PendingGuestLink {
  linkId: string;
  organizationId: string;
  conversationId: string;
  ticketUrl: string;
  linkDays: number;
}

/**
 * The two-step form of {@link issueGuestLink}, for an email that may turn out
 * not to be sent (#182 C10, the guest's reply email): the new link is
 * inserted and NOTHING is revoked; the caller sends, then settles it with
 * {@link settleGuestLink}.
 *
 * Why not the one-transaction replace: the reply email's job is safe to run
 * twice because its send is keyed, so a rerun's send can be a duplicate that
 * goes nowhere. Revoking before the send would end the link in the email that
 * WAS delivered and replace it with one nobody received. `issueGuestLink` and
 * its callers keep the one-transaction form.
 *
 * Null when the conversation is not a guest's ticket; with `chat`, a guest's
 * chat is one too (#340): the same link, to the same page, opens it.
 */
export async function mintPendingGuestLink(
  conversationId: string,
  now: Date = new Date(),
  options: { chat?: boolean } = {},
): Promise<PendingGuestLink | null> {
  const conversation = await findGuestConversationForLink(conversationId, options);
  if (!conversation?.requesterEmail) return null;
  // Not held to the recipient's daily count (#183 D3 review): that count is
  // for the emails a stranger can have sent (the acknowledgement, the
  // transcript). These carry the organisation's own words: an answer, a
  // solve, a link an operator re-sends (which has its own limit).
  const token = generateOpaqueToken();
  const days = await guestLinkDays();
  const link = await insertGuestLink({
    organizationId: conversation.organizationId,
    conversationId: conversation.id,
    tokenHash: hashOpaqueToken(token),
    email: conversation.requesterEmail,
    expiresAt: new Date(now.getTime() + days * 86_400_000),
  });
  const storefront = await getStorefrontUrl(organizationById(conversation.organizationId));
  return {
    linkId: link.id,
    organizationId: conversation.organizationId,
    conversationId: conversation.id,
    ticketUrl: `${storefront}${GUEST_TICKET_PATH}#${token}`,
    linkDays: days,
  };
}

/**
 * After the send: a delivered email's link becomes the guest's way in, so
 * every live link minted BEFORE it is revoked (a link minted after it belongs
 * to a send still in flight, which settles on its own); an email not
 * delivered (a duplicate of one already sent, a skip, a refusal) takes its
 * own new link with it, and the links the guest holds stay as they were.
 */
export async function settleGuestLink(
  pending: PendingGuestLink,
  delivered: boolean,
  now: Date = new Date(),
): Promise<void> {
  if (delivered) {
    await revokeOlderGuestLinks(
      pending.organizationId,
      pending.conversationId,
      pending.linkId,
      now,
    );
  } else {
    await revokeGuestLink(pending.organizationId, pending.conversationId, pending.linkId, now);
  }
}

/** What a live link opens. */
export interface GuestAccess {
  linkId: string;
  organizationId: string;
  conversationId: string;
}

/** The one answer to a link that opens nothing: unknown, revoked and expired alike. */
export const guestLinkInvalid = () =>
  new UnauthorizedError({ messageKey: "helpdesk.guest_link_invalid" });
const invalid = guestLinkInvalid;

/**
 * The conversation this token opens, or the one 401 for an unknown, revoked or
 * expired token alike. Stamps the link's use, at most once a minute.
 */
export async function resolveGuestToken(
  token: string | undefined,
  now: Date = new Date(),
): Promise<GuestAccess> {
  if (typeof token !== "string" || token.length === 0 || token.length > TOKEN_MAX) throw invalid();
  const link = await findLiveGuestLink(hashOpaqueToken(token), now);
  if (!link) throw invalid();
  await touchGuestLink(link.id, now, TOUCH_EVERY_MS);
  return {
    linkId: link.id,
    organizationId: link.organizationId,
    conversationId: link.conversationId,
  };
}

/** Revoke the conversation's live links (an operator's revoke). The number revoked. */
export function revokeGuestLinks(
  organizationId: string,
  conversationId: string,
  now: Date = new Date(),
): Promise<number> {
  return revokeConversationGuestLinks(organizationId, conversationId, now);
}

/** Revoke every live link sent to an address, in every organisation (a guest's erasure). */
export function revokeGuestLinksForAddress(email: string, now: Date = new Date()): Promise<number> {
  return revokeGuestLinksOfAddress(email.trim(), now);
}
