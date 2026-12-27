import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../../generated/prisma/client.js";
import { logger as processLogger } from "../../../lib/logger.js";
import {
  agentAnsweredSince,
  findFirstRequesterText,
  findQueueChatsWaitingSince,
  findQueuesWaitingSince,
  lastSeqOf,
  lockLiveSession,
  moveSession,
} from "../../../repositories/helpdesk/chat-routing.repository.js";
import {
  inDeskTransaction,
  lockDeskConversation,
} from "../../../repositories/helpdesk/desk-write.repository.js";
import { appendMessageInTransaction, type HelpdeskMessageRow } from "../core/message.service.js";
import { publishAndMark } from "../realtime/republish.js";
import { publishConversationChanged } from "../realtime/state-events.js";
import { noticeTicketWaiting } from "../notify/dispatcher.js";
import { requestRouting } from "../routing/triggers.js";
import { presenceStore } from "../routing/presence.service.js";
import { isFeatureEnabled } from "../../features/feature-flags.service.js";
import { HELPDESK_TICKETS_FEATURE } from "../features.js";
import { openTicket } from "../ticket/ticket.service.js";
import { nextChatState } from "./chat-state.js";
import {
  teamChatAvailability,
  type ChatAvailability,
  type OfflineReason,
} from "./routing/availability.service.js";

/**
 * A chat with nobody to take it (#183 D5, `livechat-technical.md` §4.4,
 * `livechat-product.md` §4.1 and edge case 4).
 *
 * - **At the start.** The widget (D3) asks {@link chatStartPlan} before it
 *   opens the conversation. Live: it queues a session. Offline, with the
 *   widget's `offlineMode` `ticket` (the default) and the instance's tickets
 *   on (`helpdesk_tickets`, without which the visitor could never read the
 *   ticket's answer): it opens the conversation
 *   with its first message and calls {@link openOfflineTicket} in the same
 *   transaction, so the visitor's message is a NEW ticket from the first
 *   moment. With `queued_chat`: it queues the session as if online, and the chat
 *   waits for whoever comes back.
 * - **While waiting.** A chat already queued when every operator of its team
 *   goes away becomes a ticket too: the sweep ({@link runChatOfflineSweep})
 *   ends its session as `converted` and opens the ticket on the same
 *   conversation; no message is copied (D-011 §1).
 *
 * The ticket is opened through C4's `openTicket`, as NEW; its status moves
 * afterwards only through `applyTicketEvent`. `isOpen` stays as it is: the
 * session ends and the NEW ticket keeps the conversation open.
 */

type Tx = Prisma.TransactionClient;

/** What a message left with nobody online becomes: the widget's `offlineMode`. */
export type OfflineOutcome = "ticket" | "queued_chat";

/**
 * A widget's `offlineMode` as an outcome: a ticket unless it says `queued_chat`
 * (or no widget names one), and only while the instance's tickets are on; with
 * them off a ticket is one the visitor could never read, so the chat waits.
 */
export const offlineOutcomeOf = (
  offlineMode: string | null | undefined,
  ticketsOn: boolean,
): OfflineOutcome => (ticketsOn && offlineMode !== "queued_chat" ? "ticket" : "queued_chat");

export type ChatStartPlan =
  | { live: true; availability: ChatAvailability }
  | { live: false; outcome: OfflineOutcome; availability: ChatAvailability };

/**
 * How a new chat for `departmentId` (null: no team) starts: live (queued for
 * an agent), or as an offline message, and then what it becomes.
 */
export async function chatStartPlan(
  organizationId: string,
  departmentId: string | null,
  offlineMode: string | null,
  now: Date = new Date(),
): Promise<ChatStartPlan> {
  const availability = await teamChatAvailability(organizationId, departmentId, now);
  if (availability.state !== "offline") return { live: true, availability };
  const ticketsOn = await isFeatureEnabled(HELPDESK_TICKETS_FEATURE);
  return { live: false, outcome: offlineOutcomeOf(offlineMode, ticketsOn), availability };
}

/** The longest subject a ticket takes. */
const SUBJECT_MAX = 250;

function subjectFrom(text: string | null): string {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length <= SUBJECT_MAX ? line : `${line.slice(0, SUBJECT_MAX - 1)}…`;
}

/**
 * Open the offline message's ticket, in the widget's transaction that opened
 * the conversation (D3): NEW, numbered next, its source `chat`, its subject
 * the visitor's first words.
 */
export async function openOfflineTicket(
  tx: Tx,
  input: { conversationId: string; organizationId: string },
) {
  const text = await findFirstRequesterText(tx, input.conversationId, 1);
  return openTicket(tx, {
    conversationId: input.conversationId,
    organizationId: input.organizationId,
    subject: subjectFrom(text),
    source: { type: "chat", id: input.conversationId },
  });
}

/** What became of a waiting chat the sweep looked at. */
export type ConversionOutcome =
  | { kind: "converted"; ticketNumber: number }
  /** By the time its row was locked it no longer waited: an agent took it, it ended, it moved. */
  | { kind: "skipped"; reason: "not_waiting" };

/** A seam for the race test: called after the decision to convert, before the conversation's lock. */
export interface ConversionHooks {
  beforeLock?: () => Promise<void>;
}

/**
 * Turn a waiting chat into a ticket: under the conversation's lock, only if
 * its session still waits and nobody owns it. Of a conversion and an agent
 * taking the chat at once, the row lock lets one through and the other finds
 * nothing to do; a chat never ends up both a ticket and served live.
 */
export async function convertWaitingChat(
  conversationId: string,
  reason: OfflineReason,
  options: { hooks?: ConversionHooks; logger?: FastifyBaseLogger } = {},
): Promise<ConversionOutcome> {
  await options.hooks?.beforeLock?.();
  const done = await inDeskTransaction(async (tx) => {
    const conversation = await lockDeskConversation(tx, conversationId);
    if (!conversation || !conversation.isOpen || conversation.assigneeId !== null) return null;
    const session = await lockLiveSession(tx, conversationId);
    if (!session || session.state !== "QUEUED") return null;
    const outcome = nextChatState(session.state, { type: "end", by: "converted" });
    if (outcome.kind !== "change") return null;

    const now = new Date();
    const answered = await agentAnsweredSince(tx, conversationId, session.firstSeq);
    const { message } = await appendMessageInTransaction(tx, {
      conversationId,
      kind: "EVENT",
      visibility: "INTERNAL",
      author: { type: "SYSTEM" },
      event: { type: "chat_offline", reason },
      channel: "system",
    });
    const moved = await moveSession(tx, session.id, session.state, {
      state: outcome.t.to,
      ...(outcome.t.agent === "clear" ? { agentId: null } : {}),
      endedAt: now,
      endedBy: outcome.t.endedBy!,
      lastSeq: await lastSeqOf(tx, conversation.organizationId, conversationId),
      missed: !answered,
    });
    if (!moved) return null;
    const text = await findFirstRequesterText(tx, conversationId, session.firstSeq);
    const ticket = await openTicket(tx, {
      conversationId,
      organizationId: conversation.organizationId,
      subject: subjectFrom(text),
      source: { type: "chat", id: session.id },
    });
    return { message, ticketNumber: ticket.number };
  });
  if (!done) return { kind: "skipped", reason: "not_waiting" };
  await settleConversion(conversationId, done.message, options.logger ?? processLogger);
  return { kind: "converted", ticketNumber: done.ticketNumber };
}

/** After the commit: the event, the desk's view of the conversation, and routing it as a ticket. */
async function settleConversion(
  conversationId: string,
  event: HelpdeskMessageRow,
  log: FastifyBaseLogger,
): Promise<void> {
  try {
    await publishAndMark(event);
    await publishConversationChanged(conversationId);
  } catch (error) {
    // The republish sweep takes the event; the desk reads the rest on its next fetch.
    log.warn({ err: error, conversationId }, "helpdesk offline conversion not published");
  }
  await requestRouting({ conversationId });
  // Nobody took the chat: whoever may take the ticket is told of it (#340).
  await noticeTicketWaiting(conversationId, null);
}

/** How long a chat waits before the sweep may turn it into a ticket: a lost heartbeat or two. */
export const CHAT_OFFLINE_GRACE_MS = 3 * 60 * 1000;
/** The most chats one sweep tries to convert; the rest wait for the next. */
export const CHAT_OFFLINE_SWEEP_LIMIT = 500;

export interface OfflineSweepResult {
  /** The chats waiting past their grace from a widget whose offline messages are tickets. */
  looked: number;
  converted: number;
  /** Why the sweep converted nothing at all, when it stood down. */
  skipped?: "tickets_off" | "presence_unreadable";
}

/**
 * Whether presence can be read now. Presence reads as absent when Redis is
 * away (`presence.service.ts`), which is right for routing (nothing is handed
 * out) and wrong here: "nobody is there" would turn every waiting chat into a
 * ticket, which cannot be undone. So the sweep asks first, and stands down.
 */
async function presenceReadable(): Promise<boolean> {
  const redis = presenceStore();
  if (!redis) return false;
  try {
    return (await redis.ping()) === "PONG";
  } catch {
    return false;
  }
}

/**
 * The `helpdesk.chat-offline` sweep: every chat that has waited past
 * {@link CHAT_OFFLINE_GRACE_MS} in a queue nobody is left to take, from a
 * widget whose offline messages are tickets, becomes one.
 *
 * It stands down when the instance's tickets are off (the chats wait), and
 * when presence cannot be read (an outage is not everybody leaving).
 *
 * Office hours are not asked here: a chat already waiting when the hours end
 * is still served by whoever is there (`livechat-product.md` edge case 5);
 * only nobody being available, or the team being switched off, converts it.
 *
 * ## A queue at a time
 *
 * Whether a chat converts is its queue's question (is anybody there?), and
 * presence is in Redis, not in a column a query can filter on. So the sweep
 * reads the queues first, asks each one, and reads chats only from the queues
 * nobody is left in. Never "the first 500 waiting chats of the instance, then
 * a filter in code": chats that only wait (a full team's, a busy one's) never
 * leave by themselves, and one organisation with enough of them would hide
 * every other organisation's for as long as they stand. A `queued_chat`
 * widget's chats are left out by the read itself. At most
 * {@link CHAT_OFFLINE_SWEEP_LIMIT} conversions are tried in a run, each in a
 * transaction of its own: one that throws is logged, and the chats after it go on.
 */
export async function runChatOfflineSweep(
  now: Date = new Date(),
  options: { hooks?: ConversionHooks; logger?: FastifyBaseLogger; limit?: number } = {},
): Promise<OfflineSweepResult> {
  const log = options.logger ?? processLogger;
  const queuedBefore = new Date(now.getTime() - CHAT_OFFLINE_GRACE_MS);
  const queues = await findQueuesWaitingSince(queuedBefore);
  const looked = queues.reduce((sum, queue) => sum + queue.waiting, 0);
  if (looked === 0) return { looked: 0, converted: 0 };
  if (!(await isFeatureEnabled(HELPDESK_TICKETS_FEATURE))) {
    return { looked, converted: 0, skipped: "tickets_off" };
  }
  if (!(await presenceReadable())) {
    log.warn("helpdesk presence unreadable; the offline sweep converts nothing this run");
    return { looked, converted: 0, skipped: "presence_unreadable" };
  }
  let budget = options.limit ?? CHAT_OFFLINE_SWEEP_LIMIT;
  let converted = 0;
  for (const queue of queues) {
    if (budget <= 0) break;
    const verdict = await teamChatAvailability(queue.organizationId, queue.departmentId, now, log, {
      ignoreHours: true,
    });
    // A full queue is still a queue: the chats in it wait their turn.
    if (verdict.reason !== "nobody_available" && verdict.reason !== "team_inactive") continue;
    const reason = verdict.reason;
    for (const conversationId of await findQueueChatsWaitingSince(queue, queuedBefore, budget)) {
      budget -= 1;
      try {
        const outcome = await convertWaitingChat(conversationId, reason, {
          hooks: options.hooks,
          logger: log,
        });
        if (outcome.kind === "converted") converted += 1;
      } catch (error) {
        log.error({ err: error, conversationId }, "helpdesk offline sweep: conversion failed");
      }
    }
  }
  return { looked, converted };
}
