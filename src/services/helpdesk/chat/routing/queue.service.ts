import {
  countQueuedAhead,
  findQueuedSession,
  findRecentWaits,
} from "../../../../repositories/helpdesk/chat-routing.repository.js";

/**
 * Where a waiting visitor stands (#183 D5, `livechat-technical.md` §4.2): their
 * place in the queue and, when there is enough to go on, how long they should
 * expect to wait. For the widget (D3) to answer a chat's start and its reads.
 *
 * - **Position:** 1 for the chat that has waited longest, by `queuedAt` among
 *   the chats waiting in the same queue (the team's, or the organisation's
 *   unrouted chats); the session's id breaks a tie.
 * - **Expected wait** [inference in the proposal]: the median wait of the
 *   queue's last {@link WAIT_SAMPLE} chats an agent took, of those queued in the
 *   last {@link WAIT_WINDOW_MS}, times the position. Hidden (null) under
 *   {@link MIN_WAIT_SAMPLES}: a guess from two chats would mislead more than it
 *   helps.
 */

export const WAIT_SAMPLE = 20;
export const MIN_WAIT_SAMPLES = 5;
export const WAIT_WINDOW_MS = 60 * 60 * 1000;

export interface QueueStanding {
  /** 1: next. */
  position: number;
  /** Seconds, rounded up; null with too few recent chats to say. */
  expectedWaitSeconds: number | null;
}

/** The median of the samples times the position, or null under {@link MIN_WAIT_SAMPLES}. */
export function expectedWait(samples: readonly number[], position: number): number | null {
  if (samples.length < MIN_WAIT_SAMPLES) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.ceil(median * position);
}

/**
 * Where the organisation's conversation stands in its queue, or null when it
 * is not waiting there: no live session, one an agent serves, or a
 * conversation of another organisation (which, for this one, does not exist).
 */
export async function queueStanding(
  organizationId: string,
  conversationId: string,
  now: Date = new Date(),
): Promise<QueueStanding | null> {
  const session = await findQueuedSession(organizationId, conversationId);
  if (!session) return null;
  const [ahead, waits] = await Promise.all([
    countQueuedAhead(organizationId, session.departmentId, session.queuedAt, session.id),
    findRecentWaits(
      organizationId,
      session.departmentId,
      new Date(now.getTime() - WAIT_WINDOW_MS),
      WAIT_SAMPLE,
    ),
  ]);
  const position = ahead + 1;
  return { position, expectedWaitSeconds: expectedWait(waits, position) };
}
