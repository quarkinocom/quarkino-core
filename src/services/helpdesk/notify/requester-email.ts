import { logger } from "../../../lib/logger.js";
import { HELPDESK_NOTIFY_REQUESTER_JOB, helpdeskQueue } from "../../../lib/queue/queues.js";
import {
  agentAnswersAfter,
  claimEmailedUpTo,
  findNoticeConversation,
  requesterDeliveredSeq,
} from "../../../repositories/helpdesk/notify.repository.js";
import { notify, type NotifyOutcome } from "../../notifications/notify.js";
import { mintPendingGuestLink, settleGuestLink } from "../guest/guest-link.service.js";
import { emailDelaySeconds, requesterEmailJobId } from "./dispatcher.js";
import { REPLY_WAITING_EVENT, REPLY_WAITING_GUEST_EVENT } from "./events.js";
import { isFeatureEnabled } from "../../features/feature-flags.service.js";
import { HELPDESK_TICKETS_FEATURE } from "../features.js";
import { REQUESTER_ONLINE_SECONDS, requesterLooking } from "./attention.js";
import { CHAT_AGENT_REPLIED_EVENT, CHAT_REPLY_WAITING_GUEST_EVENT } from "./chat-events.js";
import { wasChatConversation } from "./chat.js";

/**
 * The delayed email to a requester about an agent's answers (#182 C10, D-011
 * §7.3), the `helpdesk.notify-requester` job.
 *
 * An agent's public answer enqueues it with id `nr-<conversationId>` and a
 * delay of `helpdesk_email_delay_seconds`. While it waits, a second or third
 * answer adds no job, so the answers of one wait share this one email. When it
 * runs:
 *
 * 1. the answers it may tell are the agent's PUBLIC text messages with
 *    `publicSeq` above both the requester's delivered receipt and
 *    `lastEmailedPublicSeq`. None (the requester read them meanwhile, or an
 *    earlier run sent them) sends nothing;
 * 2. it sends one `helpdesk.reply_waiting` email (a guest's:
 *    `helpdesk.reply_waiting_guest`, with a new link to the ticket) quoting the newest
 *    {@link ANSWERS_QUOTED} answers, oldest first, with
 *    `dedupeKey = reply:<conversationId>:<newest publicSeq>`. That key is what
 *    makes the job safe to run twice: a second send over the same answers,
 *    concurrent or replayed, writes no second delivery;
 * 3. only then does it record them as told, raising `lastEmailedPublicSeq` to
 *    the newest when nobody raised it as far already. A send the queue refused,
 *    or a route that failed inside `notify`, records nothing and fails the run, so BullMQ's retry sends it; a record
 *    that fails after a send is retried too, and the retry's send is a
 *    duplicate of the first;
 * 4. an answer written while it ran, after its read, is past what it claimed
 *    (or past the receipt, when nothing was new): a follow-up job takes it
 *    after another wait. A run that lost the claim leaves that to the winner.
 *
 * **A chat** (#183 D8, no ticket, a session ended or not) is emailed the
 * same way, as `helpdesk.chat_agent_replied`, to a signed-in requester.
 *
 * **A guest's chat** (#340) is told by `helpdesk.chat_reply_waiting_guest`, at
 * the address they left. It was typed into a form and nobody proved it, so:
 *
 * - it carries a link to the conversation and never a word of it, minted and
 *   settled as a guest ticket's is ({@link mintPendingGuestLink});
 * - **one per absence**: told of an answer they have not received, they are told
 *   nothing more until they come back, however many answers follow. They are
 *   back when their receipt (or a message of theirs) reaches what the last
 *   email covered;
 * - never while they have the chat open: it is asked again after another wait;
 * - as an answer to a guest's ticket, it is not held to the daily count of emails a stranger
 *   can ask for (`RECIPIENT_DAILY`): only an operator's answer sends it;
 * - with the requester's tickets off (`helpdesk_tickets`) the page the link opens
 *   is off too, and nothing is sent.
 *
 * Chatwoot, Zendesk and Intercom tell an away visitor by email too, once the
 * answer is unseen after a wait, and quote it; Intercom can send an "Open in
 * Messenger" link instead. The link without the words is the stricter form, for
 * an address nobody proved
 * (https://www.chatwoot.com/docs/product/channels/live-chat/conversation-continuity,
 * https://support.zendesk.com/hc/en-us/articles/4408829095706,
 * https://www.intercom.com/help/en/articles/3527623-sending-notifications-without-conversation-content).
 */

/** How many answers one email quotes. Older ones are in the thread. */
export const ANSWERS_QUOTED = 3;

export interface RequesterEmailOutcome {
  sent: boolean;
  /** Why nothing was sent, when nothing was. */
  reason?:
    | "no_ticket"
    | "no_address"
    | "nothing_new"
    | "claimed_elsewhere"
    /** A guest's chat: told of this absence already, looking now, or no page to open. */
    | "told_this_absence"
    | "looking"
    | "tickets_off";
  /** The newest answer the email covered. */
  upToPublicSeq?: number;
  /** How many answers it quoted. */
  quoted?: number;
}

/** What a ticket's email reads. */
function ticketOf(
  conversation: { id: string; organizationId: string },
  ticket: { number: number; subject: string },
  replyBody: string,
) {
  return {
    ticketNumber: String(ticket.number),
    subject: ticket.subject,
    replyBody,
    conversationId: conversation.id,
    organizationId: conversation.organizationId,
  };
}

/** One run of the job for one conversation. `now` is the clock a test controls. */
export async function runRequesterEmail(
  conversationId: string,
  now: Date = new Date(),
): Promise<RequesterEmailOutcome> {
  const conversation = await findNoticeConversation(conversationId);
  if (!conversation) return { sent: false, reason: "no_ticket" };
  const chat = wasChatConversation(conversation);
  if (!conversation.ticket && !chat) return { sent: false, reason: "no_ticket" };
  if (!conversation.requesterUserId && !conversation.requesterEmail) {
    return { sent: false, reason: "no_address" };
  }

  const delivered = await requesterDeliveredSeq(conversation.id);
  const guestChat = chat && !conversation.requesterUserId;
  if (guestChat && conversation.lastEmailedPublicSeq > delivered) {
    return { sent: false, reason: "told_this_absence" };
  }
  const floor = Math.max(delivered, conversation.lastEmailedPublicSeq);
  const answers = await agentAnswersAfter(conversation.id, floor, ANSWERS_QUOTED);
  if (answers.length === 0) {
    // An answer may have committed after the read above, while this job was
    // still active and its own enqueue was ignored.
    await followUpIfAnswered(conversation.id, conversation.organizationId, floor, now);
    return { sent: false, reason: "nothing_new" };
  }

  const upTo = answers[0]!.publicSeq!;
  // Plain text, a blank line between answers; the email's HTML part shows the
  // line breaks, and nothing but the agents' own words is in it.
  const replyBody = [...answers]
    .reverse()
    .map((answer) => answer.body ?? "")
    .join("\n\n");
  const keyed = {
    onlyKinds: ["email" as const],
    dedupeKey: `reply:${conversation.id}:${upTo}`,
    origin: { type: "helpdesk_conversation", id: conversation.id },
  };
  let outcome: NotifyOutcome;
  if (guestChat) {
    if (await requesterLooking(conversation.id)) {
      // Their page will say so with a receipt; if they leave without one, this run's next finds it.
      await askAgain(
        conversation.id,
        conversation.organizationId,
        `${upTo}-${now.getTime()}`,
        REQUESTER_ONLINE_SECONDS,
      );
      return { sent: false, reason: "looking" };
    }
    if (!(await isFeatureEnabled(HELPDESK_TICKETS_FEATURE))) {
      return { sent: false, reason: "tickets_off" };
    }
    const link = await mintPendingGuestLink(conversation.id, now, { chat: true });
    if (!link) return { sent: false, reason: "no_address" };
    outcome = await notify(
      CHAT_REPLY_WAITING_GUEST_EVENT,
      {
        chatUrl: link.ticketUrl,
        linkDays: String(link.linkDays),
        conversationId: conversation.id,
        organizationId: conversation.organizationId,
      },
      { ...keyed, anonymous: guestAddress(conversation) },
    );
    await settleGuestLink(link, outcome.accepted > 0, now);
  } else if (!conversation.ticket) {
    outcome = await notify(
      CHAT_AGENT_REPLIED_EVENT,
      {
        count: String(answers.length),
        replyBody,
        conversationId: conversation.id,
        organizationId: conversation.organizationId,
      },
      { ...keyed, accounts: conversation.requesterUserId! },
    );
  } else if (conversation.requesterUserId) {
    outcome = await notify(
      REPLY_WAITING_EVENT,
      ticketOf(conversation, conversation.ticket, replyBody),
      {
        ...keyed,
        accounts: conversation.requesterUserId,
      },
    );
  } else {
    // A guest's email carries a new link to the ticket. It is settled after
    // the send: a delivered email's link ends the older ones; one that went
    // nowhere (a duplicate of a delivered one, a skip, a failure) ends only
    // itself, so the link the guest last received keeps working.
    const link = await mintPendingGuestLink(conversation.id, now);
    if (!link) return { sent: false, reason: "no_address" };
    outcome = await notify(
      REPLY_WAITING_GUEST_EVENT,
      {
        ...ticketOf(conversation, conversation.ticket, replyBody),
        ticketUrl: link.ticketUrl,
        linkDays: String(link.linkDays),
      },
      {
        ...keyed,
        anonymous: guestAddress(conversation),
      },
    );
    await settleGuestLink(link, outcome.accepted > 0, now);
  }

  if (outcome.notEnqueued > 0 || outcome.failed > 0) {
    // Nothing is recorded as told: the run fails, and its retry sends again.
    throw new Error(`helpdesk.notify-requester: the email of ${conversation.id} was not sent`);
  }
  // Told, or told already by a run over the same answers (a duplicate), or
  // deliberately not (a preference, the feature off): recorded either way.
  if (!(await claimEmailedUpTo(conversation.id, upTo))) {
    // Another run over these answers recorded them first; any later answer
    // is its follow-up's.
    return { sent: outcome.accepted > 0, reason: "claimed_elsewhere", upToPublicSeq: upTo };
  }

  await followUpIfAnswered(conversation.id, conversation.organizationId, upTo, now);
  return { sent: outcome.accepted > 0, upToPublicSeq: upTo, quoted: answers.length };
}

/**
 * An answer committed while this run was between its read and its end found
 * this job still active, and BullMQ ignored its enqueue under the same id. It
 * is taken by a job of its own id, after the organisation's wait.
 */
async function followUpIfAnswered(
  conversationId: string,
  organizationId: string,
  upTo: number,
  now: Date,
): Promise<void> {
  const newer = await agentAnswersAfter(conversationId, upTo, 1);
  if (newer.length === 0) return;
  const seq = newer[0]!.publicSeq!;
  logger.info({ conversationId, seq, at: now.toISOString() }, "helpdesk answer after the email");
  await askAgain(conversationId, organizationId, String(seq));
}

/** A guest's address is the conversation's, read here. */
function guestAddress(conversation: {
  id: string;
  requesterEmail: string | null;
  requesterLocale: string | null;
}) {
  return {
    address: conversation.requesterEmail!,
    originType: "helpdesk_conversation",
    originId: conversation.id,
    ...(conversation.requesterLocale ? { locale: conversation.requesterLocale } : {}),
  };
}

/** This job again after the organisation's wait (at least `atLeast` seconds), under an id of its own. */
async function askAgain(
  conversationId: string,
  organizationId: string,
  suffix: string,
  atLeast = 0,
): Promise<void> {
  await helpdeskQueue.add(
    HELPDESK_NOTIFY_REQUESTER_JOB,
    { conversationId },
    {
      jobId: `${requesterEmailJobId(conversationId)}-${suffix}`,
      delay: Math.max(await emailDelaySeconds(organizationId), atLeast) * 1000,
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
}
