import { logger } from "../../../lib/logger.js";
import {
  HELPDESK_NOTIFY_REQUESTER_JOB,
  HELPDESK_NOTIFY_TEAM_JOB,
  helpdeskQueue,
} from "../../../lib/queue/queues.js";
import type { HelpdeskMessageRow } from "../../../repositories/helpdesk/message.repository.js";
import {
  departmentMemberIds,
  findNoticeConversation,
  type NoticeConversation,
} from "../../../repositories/helpdesk/notify.repository.js";
import { notify } from "../../notifications/notify.js";
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";
import { attendingOf } from "../core/presence.service.js";
import { canSee, type ConversationAccess } from "../core/visibility.js";
import { operatorScopeIn } from "../core/operator-scope.js";
import type { AssignmentMove } from "../routing/assignment.service.js";
import { TICKET_RECEIVED_EVENT } from "../guest/events.js";
import { ASSIGNED_EVENT, REPLY_WAITING_EVENT, REQUESTER_REPLIED_EVENT } from "./events.js";

/**
 * Who the helpdesk tells what (#182 C10, D-011 §7.1 rule 2): the one place
 * that decides, per recipient, which notices go out. Channel routing,
 * templates, preferences, consent and locale stay `notify()`'s.
 *
 * Every entry point runs AFTER the write it is about has committed, from a
 * one-line call in the service that made it, and never throws into it: a
 * notice that could not be sent is logged, and the reply, the move or the new
 * ticket stands.
 *
 * ## The rules every notice keeps
 *
 * - **Never the actor.** An agent is not told of their own answer, an operator
 *   of a conversation they took, a requester who is also an operator of their
 *   own message. The one exception is the acknowledgement of a new ticket,
 *   which is the requester's receipt for what they did.
 * - **Never a note to a requester.** Only a PUBLIC text message reaches a
 *   requester's notice; an INTERNAL message, an event, and a status move are
 *   never one.
 * - **An operator only within their visibility.** Each operator is resolved
 *   as a request of theirs would be (`operatorScopeIn`, then `canSee`): one
 *   who left the organisation, lost `helpdesk:work`, or no longer sees the
 *   conversation is told nothing about it.
 * - **Attention suppresses.** An operator attending the conversation (a live
 *   `hd:attending` field) is told by the socket alone. A requester whose
 *   receipt already covers an answer is not emailed about it
 *   (`requester-email.ts`).
 *
 * ## What is not decided here yet
 *
 * - An operator's declared OFFLINE status (no push) is routing's (C8).
 * - A requester's "thread open" presence (`hd:req-online`) has no writer, so
 *   an account's push about an answer is not suppressed by it, and the email
 *   always waits the full delay.
 * - Tickets only: a conversation without a ticket (a chat) is the chat lanes'.
 */

/** What every notice's copy reads: the ticket, by number and subject. */
function ticketContext(conversation: NoticeConversation & { ticket: { number: number } }) {
  return {
    ticketNumber: String(conversation.ticket.number),
    subject: conversation.ticket.subject,
    conversationId: conversation.id,
    organizationId: conversation.organizationId,
  };
}

const originOf = (conversation: { id: string }) => ({
  type: "helpdesk_conversation",
  id: conversation.id,
});

/** What a device folds a conversation's pushes into: one notification per conversation. */
export const collapseKeyOf = (conversationId: string) => `helpdesk.${conversationId}`;

/** The delayed email's job id: one per conversation at a time (BullMQ refuses a `:`). */
export const requesterEmailJobId = (conversationId: string) => `nr-${conversationId}`;

/** The team notice's job of one requester message: `nt-<conversationId>-<publicSeq>`. */
export const teamNoticeJobId = (conversationId: string, seq: number) =>
  `nt-${conversationId}-${seq}`;

/** The setting holding how long an answer waits before the requester is emailed. */
export const EMAIL_DELAY_SETTING = "helpdesk_email_delay_seconds";
const EMAIL_DELAY_DEFAULT_SECONDS = 120;

/** The organisation's wait before the requester is emailed, in seconds, held to 0..3600. */
export async function emailDelaySeconds(organizationId: string): Promise<number> {
  const raw = await resolveSettingValue(EMAIL_DELAY_SETTING, organizationById(organizationId));
  const seconds = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : NaN;
  if (Number.isNaN(seconds)) return EMAIL_DELAY_DEFAULT_SECONDS;
  return Math.min(3600, Math.max(0, seconds));
}

/** Run one notice, logging instead of throwing: the write it follows has committed. */
async function guarded(what: string, conversationId: string, work: () => Promise<void>) {
  try {
    await work();
  } catch (error) {
    logger.warn(
      { conversationId, notice: what, error: (error as Error).message },
      "helpdesk notice not sent",
    );
  }
}

async function ticketConversation(conversationId: string) {
  const conversation = await findNoticeConversation(conversationId);
  if (!conversation?.ticket) return null;
  return conversation as NoticeConversation & { ticket: { number: number; subject: string } };
}

/**
 * The operators among `candidates` who may be told about this conversation:
 * not the actor, not attending it, and seeing it from its organisation. `at`
 * is where the conversation is after the write (an assignment's new place).
 */
async function reachableOperators(
  candidates: readonly string[],
  at: ConversationAccess & { id: string },
  actorId: string | null,
): Promise<string[]> {
  const unique = [...new Set(candidates)].filter((id) => id !== actorId);
  if (unique.length === 0) return [];
  const attending = new Set((await attendingOf(at.id)).map((a) => a.userId));
  const out: string[] = [];
  for (const userId of unique) {
    if (attending.has(userId)) continue;
    const scope = await operatorScopeIn(userId, at.organizationId);
    if (scope && canSee(scope, at)) out.push(userId);
  }
  return out;
}

// ---------------------------------------------------------------------------
// A message on the thread
// ---------------------------------------------------------------------------

/**
 * After a message was appended and committed (a created one; a replay told
 * nobody the first time and tells nobody now). An agent's public answer tells
 * the requester; a requester's message tells the assignee, or the team.
 */
export function noticeAppended(message: HelpdeskMessageRow, now: Date = new Date()): Promise<void> {
  return guarded("appended", message.conversationId, async () => {
    // Never a note, an event or a status move: only what the requester can read.
    if (message.visibility !== "PUBLIC" || message.kind !== "TEXT") return;
    if (message.authorType === "AGENT") await agentAnswered(message);
    else if (message.authorType === "REQUESTER") await requesterWrote(message, now);
  });
}

/**
 * An agent's public answer (D-011 §7.3, "Agent public reply"): an account's
 * devices are told at once, without the words; the email waits
 * `helpdesk_email_delay_seconds` in one job per conversation, so answers
 * inside the wait share one email (`requester-email.ts`).
 */
async function agentAnswered(message: HelpdeskMessageRow): Promise<void> {
  const conversation = await ticketConversation(message.conversationId);
  if (!conversation) return;
  if (!conversation.requesterUserId && !conversation.requesterEmail) return;
  // A requester who is the answering agent (staff testing their own desk) is
  // told of their own words neither now nor by email.
  if (conversation.requesterUserId && conversation.requesterUserId === message.authorUserId) return;

  if (conversation.requesterUserId) {
    await notify(REPLY_WAITING_EVENT, ticketContext(conversation), {
      accounts: conversation.requesterUserId,
      onlyKinds: ["push"],
      dedupeKey: `reply-push:${conversation.id}:${message.publicSeq}`,
      collapseKey: collapseKeyOf(conversation.id),
      origin: originOf(conversation),
    });
  }

  const delay = await emailDelaySeconds(conversation.organizationId);
  // One job per conversation: while one waits, a second answer adds nothing
  // and is in the email the first sends. The job leaves no record once done,
  // so the next answer after it starts a new wait.
  await helpdeskQueue.add(
    HELPDESK_NOTIFY_REQUESTER_JOB,
    { conversationId: conversation.id },
    {
      jobId: requesterEmailJobId(conversation.id),
      delay: delay * 1000,
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
}

/** The window one operator is told of a team's unowned ticket in at most once. */
export const TEAM_PUSH_WINDOW_MS = 60_000;

/** What the team notice's job carries: the message, and the minute it was written in. */
export interface TeamNoticeJob {
  conversationId: string;
  /** The requester message's `publicSeq`: the job's id. */
  seq: number;
  /** Its author's account, never told; null for a guest. */
  authorUserId: string | null;
  /**
   * The window it was written in, `floor(writtenAt / TEAM_PUSH_WINDOW_MS)`,
   * fixed at the write: a retry in a later minute is still the same notice.
   */
  window: number;
}

/**
 * A requester's message on a ticket (D-011 §7.3, "Requester message on a
 * ticket"): its assignee is told; while nobody owns it, its team's members
 * are, at most once a minute each. An unrouted, unowned ticket is the queue's,
 * and the queue's notice is not built yet.
 *
 * The team's fan-out reads every member's scope, so it is not the request's:
 * the request enqueues `helpdesk.notify-team` and the worker tells them
 * ({@link runTeamNotice}).
 */
async function requesterWrote(message: HelpdeskMessageRow, now: Date): Promise<void> {
  const conversation = await ticketConversation(message.conversationId);
  if (!conversation) return;
  if (conversation.assigneeId) {
    const accounts = await reachableOperators(
      [conversation.assigneeId],
      conversation,
      message.authorUserId,
    );
    if (accounts.length === 0) return;
    await notify(REQUESTER_REPLIED_EVENT, ticketContext(conversation), {
      accounts,
      dedupeKey: `requester-replied:${conversation.id}:${message.publicSeq}`,
      collapseKey: collapseKeyOf(conversation.id),
      origin: originOf(conversation),
    });
    return;
  }
  if (!conversation.departmentId || message.publicSeq === null) return;
  const job: TeamNoticeJob = {
    conversationId: conversation.id,
    seq: message.publicSeq,
    authorUserId: message.authorUserId,
    window: Math.floor(now.getTime() / TEAM_PUSH_WINDOW_MS),
  };
  await helpdeskQueue.add(HELPDESK_NOTIFY_TEAM_JOB, job, {
    jobId: teamNoticeJobId(conversation.id, message.publicSeq),
    removeOnComplete: true,
    removeOnFail: true,
  });
}

/**
 * The `helpdesk.notify-team` job: the team of a ticket nobody owns is told of
 * a requester's message, each member who can work it and is not attending
 * it. One notice per conversation per window: every message of one minute
 * carries the same `dedupeKey`, so a member is pushed once for all of them.
 *
 * Read again when it runs: a ticket taken or moved meanwhile is told as it is
 * now. Taken, nobody is told by this job (the taker has it in hand); moved,
 * the new team is.
 */
export async function runTeamNotice(job: TeamNoticeJob): Promise<void> {
  const conversation = await ticketConversation(job.conversationId);
  if (!conversation || conversation.assigneeId || !conversation.departmentId) return;
  const candidates = await departmentMemberIds(
    conversation.organizationId,
    conversation.departmentId,
  );
  const accounts = await reachableOperators(candidates, conversation, job.authorUserId);
  if (accounts.length === 0) return;
  await notify(REQUESTER_REPLIED_EVENT, ticketContext(conversation), {
    accounts,
    dedupeKey: `requester-replied:${conversation.id}:t${job.window}`,
    collapseKey: collapseKeyOf(conversation.id),
    origin: originOf(conversation),
  });
}

// ---------------------------------------------------------------------------
// An assignment
// ---------------------------------------------------------------------------

/**
 * After an assignment move was settled (D-011 §7.3, "Assigned to me /
 * transferred to me"): the new assignee, unless they took it themselves.
 */
export function noticeMoved(move: AssignmentMove): Promise<void> {
  return guarded("moved", move.conversationId, async () => {
    const assigneeId = move.to.assigneeId;
    if (!move.changed || !move.event || !assigneeId) return;
    if (assigneeId === move.from.assigneeId) return;
    const actorId = move.by === "system" ? null : move.by.userId;
    const conversation = await ticketConversation(move.conversationId);
    if (!conversation) return;
    const at = {
      id: conversation.id,
      organizationId: conversation.organizationId,
      assigneeId,
      departmentId: move.to.departmentId,
    };
    const accounts = await reachableOperators([assigneeId], at, actorId);
    if (accounts.length === 0) return;
    await notify(ASSIGNED_EVENT, ticketContext(conversation), {
      accounts,
      // The move's own event message: a replay of this settle is a no-op.
      dedupeKey: `assigned:${conversation.id}:${move.event.id}`,
      collapseKey: collapseKeyOf(conversation.id),
      origin: originOf(conversation),
    });
  });
}

// ---------------------------------------------------------------------------
// A new ticket
// ---------------------------------------------------------------------------

/**
 * After a requester's ticket was opened (D-011 §7.3, "Ticket created"): an
 * account's inbox row acknowledging it. A guest's acknowledgement is the email
 * with their link, which `issueGuestLink` sends.
 */
export function noticeTicketOpened(conversationId: string): Promise<void> {
  return guarded("opened", conversationId, async () => {
    const conversation = await ticketConversation(conversationId);
    if (!conversation?.requesterUserId) return;
    await notify(TICKET_RECEIVED_EVENT, ticketContext(conversation), {
      accounts: conversation.requesterUserId,
      onlyKinds: ["inbox"],
      dedupeKey: `ticket-received:${conversation.id}`,
      origin: originOf(conversation),
    });
  });
}
