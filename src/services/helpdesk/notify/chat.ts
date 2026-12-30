import { logger } from "../../../lib/logger.js";
import { requesterNameForAll } from "../core/requester-identity.js";
import { HELPDESK_NOTIFY_CHAT_JOB, helpdeskQueue } from "../../../lib/queue/queues.js";
import { findAgentProfiles } from "../../../repositories/helpdesk/agent-profile.repository.js";
import {
  countAgentAnswersAfter,
  countRequesterMessagesAfter,
  departmentMemberIds,
  findNoticeConversation,
  newestRequesterTextAfter,
  operatorReadSeq,
  requesterDeliveredSeq,
  type NoticeConversation,
} from "../../../repositories/helpdesk/notify.repository.js";
import { findOnlineOperatorIds } from "../../../repositories/helpdesk/chat-routing.repository.js";
import { notify } from "../../notifications/notify.js";
import { presentAmong } from "../routing/presence.service.js";
import {
  boundedPreview,
  CHAT_NOTICE_WINDOW_MS,
  claimWindow,
  previewAllowedIn,
  requesterLooking,
} from "./attention.js";
import {
  CHAT_AGENT_REPLIED_EVENT,
  CHAT_ASSIGNED_EVENT,
  CHAT_VISITOR_MESSAGE_EVENT,
  CHAT_WAITING_EVENT,
} from "./chat-events.js";
import { collapseKeyOf, originOf, reachableOperators } from "./reach.js";

/**
 * A live chat's notices (#183 D8, D-011 §7, `livechat-product.md` §9): who is
 * told, and when. Reached from C10's dispatcher, which hands over every
 * conversation with no ticket and a session that has not ended.
 *
 * ## Who, and when
 *
 * - **A chat assigned** (routing, a colleague, a transfer): its new agent, at
 *   once, unless they took it themselves or have it open. "Offered" has no
 *   writer yet (D5 assigns), so it is not told.
 * - **A visitor's message** in a chat an agent serves: that agent, after
 *   {@link CHAT_NOTICE_DELAY_MS}.
 * - **A visitor's message**, the first included, in a chat nobody serves yet:
 *   the team's effective operators (ONLINE, present, allowed to see it), or
 *   with no team the organisation's who may work an unrouted chat (#340),
 *   after {@link CHAT_WAITING_DELAY_MS}, only if nobody took it meanwhile.
 * - **An agent's answer**: the requester, when they are an account, after
 *   {@link CHAT_NOTICE_DELAY_MS}, unless they have the chat open; the email
 *   follows C10's delay (`requester-email.ts`), which is also how a guest who
 *   left an address is told.
 *
 * ## Decided when sent
 *
 * The request only enqueues `helpdesk.notify-chat` (one job per conversation
 * and side: BullMQ ignores a second add of a waiting id, which is what folds
 * a burst into one). When the job runs it reads everything again, in this
 * order:
 *
 * 1. the conversation: still a live chat, still open, still where it was;
 * 2. **attention**: an operator viewing it now (`hd:attending`, the 30 s
 *    presence) or a requester with it open is told nothing: the notice that
 *    waited is dropped;
 * 3. **what is unread**: the count comes from the database, past the person's
 *    read (an operator's `readSeq`) or receipt (the requester's
 *    `deliveredSeq`). Nothing unread, nothing sent: an operator who read it
 *    without posting presence is not told either;
 * 4. **the window**: one notice per person per conversation in
 *    {@link CHAT_NOTICE_WINDOW_MS} (`attention.ts`). One refused is not lost:
 *    the job is scheduled again for the window's end, under an id of that
 *    time, so every message of the window is told once, together ("3 unread");
 * 5. only then `notify()`, whose preferences, consent, locale and feature
 *    switch decide the rest.
 *
 * A suppressed or empty notice claims no window, so it delays nobody's next.
 *
 * ## The numbers, and where they come from
 *
 * - **10 s before a message is told.** Intercom waits 10 seconds before it
 *   pushes a teammate, and sends one push with every message once 10 seconds
 *   pass without a new one; a customer who reads the message in those 10
 *   seconds is not pushed
 *   (https://www.intercom.com/help/en/articles/187-how-teammates-get-notifications,
 *   https://www.intercom.com/help/faqs/how-does-intercom-deliver-push-email-and-inapp-notifications).
 *   The wait here is fixed from the first message, not restarted by each:
 *   a visitor who writes without pause is still told within 10 s.
 * - **30 s between two notices of one chat to one person**: D-011 §7.3
 *   ("one per conversation per 30 s, collapsed") and `livechat-product.md` §9
 *   ("at most one push per chat per 30 s").
 * - **10 s before a waiting chat is told to its team**: `livechat-product.md`
 *   §9, "only when it is not auto-assigned within 10 s, to avoid noise".
 *
 * Zendesk and Front document their settings (sounds, browser notifications,
 * quiet hours) but no window that this could be checked against.
 */

/** How long a chat message waits before its notice is decided (Intercom's 10 s). */
export const CHAT_NOTICE_DELAY_MS = 10_000;

/** How long a waiting chat waits before its team is told (`livechat-product.md` §9). */
export const CHAT_WAITING_DELAY_MS = 10_000;

export { CHAT_NOTICE_WINDOW_MS };

/** Who a chat notice is for: the agent serving it, its requester, or its team. */
export type ChatNoticeSide = "agent" | "requester" | "team";

export interface ChatNoticeJob {
  conversationId: string;
  side: ChatNoticeSide;
}

const SIDES: readonly ChatNoticeSide[] = ["agent", "requester", "team"];

/** The job's data, checked as the worker receives it; null when it is not one. */
export function parseChatNoticeJob(data: unknown): ChatNoticeJob | null {
  const { conversationId, side } = (data ?? {}) as Record<string, unknown>;
  if (typeof conversationId !== "string" || !SIDES.includes(side as ChatNoticeSide)) return null;
  return { conversationId, side: side as ChatNoticeSide };
}

/** The job's id: one per conversation and side while it waits (BullMQ refuses a `:`). */
export const chatNoticeJobId = (job: ChatNoticeJob) => `cn-${job.side}-${job.conversationId}`;

/** A conversation with no ticket and a chat session that has not ended. */
export function isChatConversation(conversation: NoticeConversation): boolean {
  return !conversation.ticket && conversation.chatSessions.length > 0;
}

/**
 * A conversation with no ticket that has had a chat session, ended or not:
 * what the requester's notices read. An agent who answers and then ends the
 * chat, or a chat that idles out inside the email's delay, still tells a
 * requester who was away.
 */
export function wasChatConversation(conversation: NoticeConversation): boolean {
  return !conversation.ticket && conversation._count.chatSessions > 0;
}

/** Ask for a chat notice; while one waits for the same conversation and side, nothing is added. */
export async function enqueueChatNotice(job: ChatNoticeJob): Promise<void> {
  await helpdeskQueue.add(HELPDESK_NOTIFY_CHAT_JOB, job, {
    jobId: chatNoticeJobId(job),
    delay: job.side === "team" ? CHAT_WAITING_DELAY_MS : CHAT_NOTICE_DELAY_MS,
    removeOnComplete: true,
    removeOnFail: true,
  });
}

/**
 * A message committed while this run was between its read and its send found
 * the job still active, and BullMQ ignored its enqueue under the same id: the
 * notice is asked again for the end of the window this send opened.
 */
async function followUpIfNewer(job: ChatNoticeJob, toldSeq: number, now: number): Promise<void> {
  const fresh = await findNoticeConversation(job.conversationId);
  if (fresh && fresh.lastSeq > toldSeq) {
    await retryAt(job, now + CHAT_NOTICE_WINDOW_MS, now);
  }
}

/** The same notice again when a window ends, under an id of that time. */
async function retryAt(job: ChatNoticeJob, until: number, now: number): Promise<void> {
  await helpdeskQueue.add(HELPDESK_NOTIFY_CHAT_JOB, job, {
    jobId: `${chatNoticeJobId(job)}-${until}`,
    delay: Math.max(0, until - now),
    removeOnComplete: true,
    removeOnFail: true,
  });
}

const chatContext = (conversation: NoticeConversation) => ({
  conversationId: conversation.id,
  organizationId: conversation.organizationId,
});

// ---------------------------------------------------------------------------
// An assignment
// ---------------------------------------------------------------------------

export interface ChatAssignment {
  assigneeId: string;
  departmentId: string | null;
  /** Who made the move; null for routing. Never told of their own. */
  actorId: string | null;
  /** The move's own event message: a replay of the settle is a no-op. */
  eventId: string;
}

/**
 * A chat assigned (D-011 §7.3, "Assigned to me / transferred to me"): its new
 * agent, at once, in the inbox and on their devices. Always sent when they may
 * be told, and it opens their window on the chat, so a visitor's message a
 * moment later folds into the next notice rather than buzzing again.
 */
export async function noticeChatAssigned(
  conversation: NoticeConversation,
  move: ChatAssignment,
  now: number = Date.now(),
): Promise<void> {
  const at = {
    id: conversation.id,
    organizationId: conversation.organizationId,
    assigneeId: move.assigneeId,
    departmentId: move.departmentId,
  };
  const accounts = await reachableOperators([move.assigneeId], at, move.actorId, now);
  if (accounts.length === 0) return;
  await notify(
    CHAT_ASSIGNED_EVENT,
    {
      ...chatContext(conversation),
      // Read in the panel's inbox only: a push's copy names nobody.
      visitorName: boundedPreview(requesterNameForAll(conversation) ?? ""),
    },
    {
      accounts,
      dedupeKey: `chat-assigned:${conversation.id}:${move.eventId}`,
      collapseKey: collapseKeyOf(conversation.id),
      origin: originOf(conversation),
    },
  );
  await claimWindow(conversation.id, move.assigneeId, now);
}

// ---------------------------------------------------------------------------
// The job
// ---------------------------------------------------------------------------

/** What one run came to, for the log and the tests. */
export type ChatNoticeOutcome =
  | { sent: string[] }
  | { sent: []; reason: "gone" | "not_here" | "looking" | "nothing_new" | "deferred" };

/** One run of `helpdesk.notify-chat`. `now` is the clock a test controls. */
export async function runChatNotice(
  job: ChatNoticeJob,
  now: number = Date.now(),
): Promise<ChatNoticeOutcome> {
  const conversation = await findNoticeConversation(job.conversationId);
  if (!conversation) return { sent: [], reason: "gone" };
  // The requester is told of an answer whatever became of the chat since; the
  // agent and the team only of a chat still going.
  const live =
    job.side === "requester"
      ? wasChatConversation(conversation)
      : conversation.isOpen && isChatConversation(conversation);
  if (!live) return { sent: [], reason: "gone" };
  const outcome =
    job.side === "agent"
      ? await toAgent(job, conversation, now)
      : job.side === "requester"
        ? await toRequester(job, conversation, now)
        : await toTeam(conversation, now);
  logger.debug({ conversationId: job.conversationId, side: job.side, outcome }, "chat notice");
  return outcome;
}

/** The agent serving the chat, of the visitor's messages they have not read. */
async function toAgent(
  job: ChatNoticeJob,
  conversation: NoticeConversation,
  now: number,
): Promise<ChatNoticeOutcome> {
  const agentId = conversation.assigneeId;
  // Nobody serves it any more: the team's notice is asked by the next message.
  if (!agentId) return { sent: [], reason: "not_here" };
  // Never the requester (staff trying their own widget): their own words.
  const reachable = await reachableOperators(
    [agentId],
    conversation,
    conversation.requesterUserId,
    now,
  );
  if (reachable.length === 0) return { sent: [], reason: "looking" };
  // Status is the operator's quiet hours (D-011 §7.1 rule 4): OFFLINE gets no
  // push, and this notice is a push alone.
  const [profile] = await findAgentProfiles(conversation.organizationId, [agentId]);
  if (profile?.status === "OFFLINE") return { sent: [], reason: "not_here" };

  const readSeq = await operatorReadSeq(conversation.id, agentId);
  const count = await countRequesterMessagesAfter(conversation.id, readSeq);
  if (count === 0) return { sent: [], reason: "nothing_new" };

  const claim = await claimWindow(conversation.id, agentId, now);
  if (!claim.claimed) {
    await retryAt(job, claim.until, now);
    return { sent: [], reason: "deferred" };
  }
  const preview = (await previewAllowedIn(conversation.organizationId))
    ? boundedPreview((await newestRequesterTextAfter(conversation.id, readSeq)) ?? "")
    : "";
  await notify(
    CHAT_VISITOR_MESSAGE_EVENT,
    { ...chatContext(conversation), count: String(count), preview },
    {
      accounts: agentId,
      dedupeKey: `chat-message:${conversation.id}:${conversation.lastSeq}`,
      collapseKey: collapseKeyOf(conversation.id),
      origin: originOf(conversation),
    },
  );
  await followUpIfNewer(job, conversation.lastSeq, now);
  return { sent: [agentId] };
}

/** The signed-in requester, of the agents' answers their chat has not received. */
async function toRequester(
  job: ChatNoticeJob,
  conversation: NoticeConversation,
  now: number,
): Promise<ChatNoticeOutcome> {
  const requesterId = conversation.requesterUserId;
  if (!requesterId) return { sent: [], reason: "not_here" };
  if (await requesterLooking(conversation.id)) return { sent: [], reason: "looking" };
  const delivered = await requesterDeliveredSeq(conversation.id);
  const count = await countAgentAnswersAfter(conversation.id, delivered);
  if (count === 0) return { sent: [], reason: "nothing_new" };

  const claim = await claimWindow(conversation.id, requesterId, now);
  if (!claim.claimed) {
    await retryAt(job, claim.until, now);
    return { sent: [], reason: "deferred" };
  }
  await notify(
    CHAT_AGENT_REPLIED_EVENT,
    // The push carries no words; `replyBody` is the email's (`requester-email.ts`).
    { ...chatContext(conversation), count: String(count), replyBody: "" },
    {
      accounts: requesterId,
      onlyKinds: ["push"],
      dedupeKey: `chat-answer-push:${conversation.id}:${conversation.lastSeq}`,
      collapseKey: collapseKeyOf(conversation.id),
      origin: originOf(conversation),
    },
  );
  await followUpIfNewer(job, conversation.lastSeq, now);
  return { sent: [requesterId] };
}

/**
 * The team of a chat nobody serves (D-011 §7.3, "Chat waiting, not picked up
 * in 10 s"): its effective operators only, each at most once per window. One
 * told in the window is not told again for it; the visitor's next message
 * asks again.
 */
async function toTeam(conversation: NoticeConversation, now: number): Promise<ChatNoticeOutcome> {
  if (conversation.assigneeId) return { sent: [], reason: "not_here" };
  // With no team, whoever is ONLINE in the organisation: `reachableOperators` keeps those who see it.
  const members = conversation.departmentId
    ? await departmentMemberIds(conversation.organizationId, conversation.departmentId)
    : await findOnlineOperatorIds(conversation.organizationId);
  const reachable = await reachableOperators(
    members,
    conversation,
    conversation.requesterUserId,
    now,
  );
  if (reachable.length === 0) return { sent: [], reason: "looking" };
  const online = new Set(
    (await findAgentProfiles(conversation.organizationId, reachable))
      .filter((profile) => profile.status === "ONLINE")
      .map((profile) => profile.userId),
  );
  const present = await presentAmong(
    conversation.organizationId,
    reachable.filter((id) => online.has(id)),
  );
  const accounts: string[] = [];
  for (const userId of reachable) {
    if (!present.has(userId)) continue;
    if ((await claimWindow(conversation.id, userId, now)).claimed) accounts.push(userId);
  }
  if (accounts.length === 0) return { sent: [], reason: "not_here" };
  await notify(CHAT_WAITING_EVENT, chatContext(conversation), {
    accounts,
    dedupeKey: `chat-waiting:${conversation.id}:${conversation.lastSeq}`,
    collapseKey: collapseKeyOf(conversation.id),
    origin: originOf(conversation),
  });
  return { sent: accounts };
}
