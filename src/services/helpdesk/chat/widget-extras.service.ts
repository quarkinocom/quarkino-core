import { issuePrincipalTicket } from "../../../modules/kernel/public/realtime.js";
import { resolveMessage } from "../../../i18n/message-catalog.js";
import {
  agentNamesIn,
  listPublicMessages,
} from "../../../repositories/helpdesk/requester.repository.js";
import {
  conversationHasOperatorAnswer,
  findAccountAddress,
  findFollowableConversations,
  findVisitorConversation,
  findVisitorEmail,
  findWidgetPage,
  setVisitorEmailOnce,
} from "../../../repositories/helpdesk/widget-api.repository.js";
import type { WidgetConfig } from "../../../models/helpdesk/widget-config.schemas.js";
import {
  ConflictError,
  ForbiddenError,
  LimitReachedError,
  NotFoundError,
  ValidationError,
} from "../../../utils/app-error.js";
import { notify } from "../../notifications/notify.js";
import { spendRecipient } from "../notify/recipient-limit.js";
import { threadTopic } from "../realtime/events.js";
import {
  mintAttachmentLink,
  uploadRequesterAttachment,
  type RequesterUpload,
} from "../requester/attachments.service.js";
import type { RequesterAttachmentView } from "../requester/ticket-view.js";
import { CHAT_TRANSCRIPT_EVENT } from "./events.js";
import { publishVisitorTyping } from "./typing.js";
import { visitorPrincipal } from "./visitor-principal.js";
import { spendTranscriptOf, spendVisitorLimit, typingDue } from "./visitor-limits.js";
import { actingAccount, readKey, type WidgetCall } from "./widget-call.js";
import { shows } from "./widget-view.js";

/**
 * What a widget visitor does beside writing (#183 D3, livechat-technical
 * §3.1): files, the transcript, the realtime ticket, and typing. Every
 * conversation is loaded as `widget-conversation.service.ts` loads it: the
 * visitor's own, by visitor, widget and organisation, and an account's only
 * beside its counted session.
 */

/** The most conversations one ticket follows: the realtime layer's ceiling of topics per connection. */
export const TOPICS_PER_TICKET = 16;

const NOT_FOUND = () => new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });

async function configOf(call: WidgetCall): Promise<{ config: WidgetConfig; name: string }> {
  const page = await findWidgetPage(call.widget.id);
  if (!page) throw new NotFoundError({ messageKey: "helpdesk.widget_not_found" });
  return { config: page.config as WidgetConfig, name: page.organization.name };
}

function offered(config: WidgetConfig, feature: string): void {
  if (!shows(config, feature))
    throw new ForbiddenError({ messageKey: "helpdesk.widget_feature_off" });
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/**
 * Accept a file the visitor will send in their open conversation: the
 * `helpdesk_attachment` policy (private; JPEG, PNG, WebP and PDF; at most
 * 10 MB), bound to the conversation. Uploading is an act in the widget, so a
 * counted session links the visitor first and the file is the account's; else
 * it is the visitor's, uploaded as nobody. A closed conversation takes none
 * (409 `helpdesk.closed_read_only`).
 */
export async function uploadWidgetFile(
  call: WidgetCall,
  conversationId: string,
  file: RequesterUpload,
): Promise<RequesterAttachmentView> {
  const conversation = await findVisitorConversation(readKey(call), conversationId);
  if (!conversation) throw NOT_FOUND();
  offered((await configOf(call)).config, "attachments");
  if (!conversation.isOpen) throw new ConflictError({ messageKey: "helpdesk.closed_read_only" });
  await spendVisitorLimit("upload", call.visitor.id, call.ip);
  const userId = await actingAccount(call);
  return uploadRequesterAttachment(conversation, userId, file);
}

/**
 * A short-lived link to a file of one of the visitor's conversations. Read as
 * the session's account where one counts (its conversations), else as the
 * visitor (its own conversations that name no account). A file nobody here
 * may read is the kernel's one 404.
 */
export async function widgetFileLink(call: WidgetCall, assetId: string) {
  if (call.sessionUserId !== null) {
    try {
      return await mintAttachmentLink({ userId: call.sessionUserId }, assetId);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
  }
  return mintAttachmentLink({ visitorId: call.visitor.id }, assetId);
}

// ---------------------------------------------------------------------------
// The transcript
// ---------------------------------------------------------------------------

const TIME = (at: Date) => at.toISOString().slice(0, 16).replace("T", " ");

/** The address of the account the conversation names; the request's is not read. */
async function accountRecipient(userId: string): Promise<Recipient> {
  const account = await findAccountAddress(userId);
  if (!account?.email) {
    throw new ValidationError(
      { email: "helpdesk.transcript_account_no_email" },
      { messageKey: "helpdesk.transcript_account_no_email" },
    );
  }
  return { address: account.email, keep: false, proved: account.emailVerifiedAt !== null };
}

/** Where a transcript goes; `keep` stores a given address on the visitor, `proved` an owner proved it. */
interface Recipient {
  address: string;
  keep: boolean;
  proved: boolean;
}

/**
 * The address of a visitor whose conversation names nobody: the one kept on the
 * visitor, or the one given now, which the caller keeps once it is counted.
 */
async function visitorRecipient(call: WidgetCall, input: { email?: string }): Promise<Recipient> {
  const given = input.email?.trim().toLowerCase() || null;
  const kept = await findVisitorEmail(call.visitor.id);
  if (kept !== null) {
    if (given !== null && given !== kept.toLowerCase()) {
      throw new ConflictError({ messageKey: "helpdesk.transcript_address_fixed" });
    }
    return { address: kept, keep: false, proved: false };
  }
  if (given === null) throw new ValidationError({ email: "helpdesk.transcript_email_required" });
  return { address: given, keep: true, proved: false };
}

/** Keep the given address on the visitor; a racing request with another one keeps the first. */
async function keepVisitorAddress(call: WidgetCall, address: string): Promise<void> {
  if (await setVisitorEmailOnce(call.visitor.id, address)) return;
  const winner = await findVisitorEmail(call.visitor.id);
  if (winner?.toLowerCase() !== address) {
    throw new ConflictError({ messageKey: "helpdesk.transcript_address_fixed" });
  }
}

/**
 * Email the requester the public thread of the conversation, to their own
 * address, never one a request alone carries:
 *
 * - a conversation that names an account goes to that account's own address,
 *   whatever the body or the visitor holds (on a shared computer, the visitor
 *   may carry the address a guest typed before somebody else signed in). No
 *   address on the account is 422 `helpdesk.transcript_account_no_email`.
 * - one that names nobody goes to the address stored on the visitor, or (none
 *   stored) the one given now, which is then stored. A different address while
 *   one is stored is 409 `helpdesk.transcript_address_fixed`; none at all is
 *   422.
 *
 * Once per conversation an hour, and the visitor's and the address's daily
 * counts (429).
 */
export async function emailWidgetTranscript(
  call: WidgetCall,
  conversationId: string,
  input: { email?: string },
  locale: string,
): Promise<void> {
  const conversation = await findVisitorConversation(readKey(call), conversationId);
  if (!conversation) throw NOT_FOUND();
  const { config, name } = await configOf(call);
  offered(config, "transcript");

  const recipient =
    conversation.requesterUserId !== null
      ? await accountRecipient(conversation.requesterUserId)
      : await visitorRecipient(call, input);
  // An address nobody proved receives the thread only once an operator has
  // answered in it: before that it would carry nothing but what the requester
  // typed, to whatever address they typed (the shop's mail server as a relay).
  if (
    !recipient.proved &&
    !(await conversationHasOperatorAnswer(conversation.organizationId, conversationId))
  ) {
    throw new ConflictError({ messageKey: "helpdesk.transcript_awaits_answer" });
  }
  // Counted before the address is kept, so a refused request keeps none.
  await spendVisitorLimit("transcript", call.visitor.id, call.ip);
  await spendTranscriptOf(conversationId);
  // The recipient's own daily count, across visitors, widgets and organisations.
  const mail = await spendRecipient(recipient.address);
  if (!mail.allowed) {
    throw new LimitReachedError(mail.retryAfterSeconds, { messageKey: "helpdesk.rate_limited" });
  }
  if (recipient.keep) await keepVisitorAddress(call, recipient.address);
  const address = recipient.address;

  const rows = await listPublicMessages(conversationId, { afterSeq: 0, limit: 500 });
  const agentIds = [
    ...new Set(
      rows
        .filter((r) => r.authorType !== "REQUESTER" && r.authorUserId)
        .map((r) => r.authorUserId!),
    ),
  ];
  const names = await agentNamesIn(conversation.organizationId, agentIds);
  const you = resolveMessage("helpdesk.widget.transcript_you", locale);
  const support = resolveMessage("helpdesk.widget.transcript_support", locale);
  const transcript = rows
    .filter((row) => row.redactedAt === null && row.body !== null)
    .map((row) => {
      const who =
        row.authorType === "REQUESTER"
          ? you
          : ((row.authorUserId ? names.get(row.authorUserId) : null) ?? support);
      return `[${TIME(row.createdAt)}] ${who}: ${row.body}`;
    })
    .join("\n");

  await notify(
    CHAT_TRANSCRIPT_EVENT,
    {
      organizationName: name,
      transcript,
      conversationId,
      organizationId: conversation.organizationId,
    },
    {
      onlyKinds: ["email"],
      // The visitor's own address, read here; never one only a request posted.
      anonymous: {
        address,
        originType: "helpdesk_conversation",
        originId: conversationId,
        locale,
      },
    },
  );
}

// ---------------------------------------------------------------------------
// Realtime and typing
// ---------------------------------------------------------------------------

/**
 * A realtime ticket for the visitor principal (D-011 §5.1): the thread topics
 * of the visitor's open conversations that name no account, at most
 * {@link TOPICS_PER_TICKET}, bound to the page's origin. An account's
 * conversation is read with the account's own ticket (`POST /realtime/tickets`),
 * never this one (rule 1). None open: 409 `helpdesk.chat_not_open` (a page
 * with nothing to follow opens no socket, §5.5).
 */
export async function widgetRealtimeTicket(call: WidgetCall) {
  await spendVisitorLimit("realtimeTicket", call.visitor.id, call.ip);
  const followed = await findFollowableConversations(
    {
      organizationId: call.widget.organizationId,
      widgetId: call.widget.id,
      visitorId: call.visitor.id,
    },
    TOPICS_PER_TICKET,
  );
  if (followed.length === 0) throw new ConflictError({ messageKey: "helpdesk.chat_not_open" });
  const topics = followed.map((c) => threadTopic(c.id));
  const issued = await issuePrincipalTicket(visitorPrincipal(call.visitor.id), topics, {
    origin: call.origin ?? null,
  });
  return { ...issued, topics };
}

/**
 * The visitor is typing, or stopped (§4.3): published to the operators, never
 * stored. Once per two seconds per conversation; the rest are dropped without
 * an error. Only while the chat is live, and only where the widget shows typing.
 * The publish is D7's seam (`typing.ts`).
 */
export async function widgetTyping(
  call: WidgetCall,
  conversationId: string,
  active: boolean,
): Promise<void> {
  const conversation = await findVisitorConversation(readKey(call), conversationId);
  if (!conversation) throw NOT_FOUND();
  const session = conversation.chatSessions[0];
  if (!session || session.state === "ENDED")
    throw new ConflictError({ messageKey: "helpdesk.chat_ended" });
  if (!shows((await configOf(call)).config, "typingIndicator")) return;
  if (!(await typingDue(call.visitor.id, conversationId))) return;
  await publishVisitorTyping({
    conversationId,
    organizationId: conversation.organizationId,
    visitorId: call.visitor.id,
    active,
  });
}
