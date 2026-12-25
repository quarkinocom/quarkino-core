import { logger } from "../../../lib/logger.js";
import {
  inAutoStatusTransaction,
  lockTicketAge,
  organizationsWithStatus,
  pendingQuietBefore,
  solvedBefore,
} from "../../../repositories/helpdesk/auto-status.repository.js";
import { findNoticeConversation } from "../../../repositories/helpdesk/notify.repository.js";
import type { HelpdeskMessageRow } from "../../../repositories/helpdesk/message.repository.js";
import { notify, type NotifyOutcome } from "../../notifications/notify.js";
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";
import { appendMessageInTransaction } from "../core/message.service.js";
import { mintPendingGuestLink, settleGuestLink } from "../guest/guest-link.service.js";
import { publishAndMark } from "../realtime/republish.js";
import { moveOf, publishTicketChanged, type TicketMove } from "../realtime/state-events.js";
import { TICKET_AUTO_SOLVED_EVENT, TICKET_AUTO_SOLVED_GUEST_EVENT } from "./auto-status-events.js";
import { applyTicketEvent } from "./ticket.service.js";

/**
 * The two status sweeps (#182 C11, `ticketing-technical.md` §8,
 * `ticketing-product.md` §6), each hourly on the `helpdesk` queue:
 *
 * - **`helpdesk.auto-close`**: a ticket SOLVED longer ago than its
 *   organisation's `helpdesk_auto_close_days` (default 4) moves to CLOSED by
 *   C4's `auto_close`, which closes the conversation with it. The thread takes
 *   no message once closed, so the move is told on the desk only
 *   (`publishTicketChanged`). The design names no notice for it.
 * - **`helpdesk.pending-auto-solve`**: a ticket PENDING with nothing changed on
 *   it and no public agent reply for `helpdesk_pending_auto_solve_days`
 *   (default 7; 0 switches it off) moves to SOLVED by `auto_solve`, with an
 *   internal system EVENT on the thread (`ticket_status`, as an operator's move
 *   writes) and the requester's email, `helpdesk.ticket_auto_solved` (a
 *   guest's: `…_guest`, with a new link).
 *
 * The design says "`lastAgentReplyAt` older than N days". A ticket an operator
 * set PENDING without a reply would then be solved at once, so the clock here
 * is the later of the last public reply and the ticket's last change (its move
 * to PENDING included). It can only wait longer than the design's, never less.
 *
 * ## Never a write behind a newer one
 *
 * Each ticket moves in a transaction of its own, after reading its age again
 * under the conversation's and the ticket's row locks: a requester's answer
 * (PENDING or SOLVED → OPEN) or an agent's reply that committed after the
 * candidates were read leaves it where it is. The status itself is written
 * only by C4's `applyTicketEvent`. A run that dies half-way is resumed by the
 * next: what it moved no longer qualifies.
 */

export const AUTO_CLOSE_DAYS_SETTING = "helpdesk_auto_close_days";
export const PENDING_AUTO_SOLVE_DAYS_SETTING = "helpdesk_pending_auto_solve_days";
const AUTO_CLOSE_DAYS_DEFAULT = 4;
const PENDING_AUTO_SOLVE_DAYS_DEFAULT = 7;
const DAY_MS = 86_400_000;

async function daysSetting(
  key: string,
  organizationId: string,
  fallback: number,
  min: number,
): Promise<number> {
  const raw = await resolveSettingValue(key, organizationById(organizationId));
  const days = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : NaN;
  if (Number.isNaN(days)) return fallback;
  return Math.min(365, Math.max(min, days));
}

/** The organisation's days before a solved ticket closes, held to 1..365. */
export const autoCloseDays = (organizationId: string) =>
  daysSetting(AUTO_CLOSE_DAYS_SETTING, organizationId, AUTO_CLOSE_DAYS_DEFAULT, 1);

/** The organisation's days before a quiet pending ticket is solved, held to 0..365; 0 is off. */
export const pendingAutoSolveDays = (organizationId: string) =>
  daysSetting(PENDING_AUTO_SOLVE_DAYS_SETTING, organizationId, PENDING_AUTO_SOLVE_DAYS_DEFAULT, 0);

export interface AutoStatusOutcome {
  /** The conversations whose ticket moved. */
  moved: string[];
  /** Candidates that no longer qualified under the lock. */
  skipped: number;
}

/** One run of `helpdesk.auto-close`. `now` is the clock a test controls. */
export async function runAutoClose(now: Date = new Date()): Promise<AutoStatusOutcome> {
  const outcome: AutoStatusOutcome = { moved: [], skipped: 0 };
  for (const organizationId of await organizationsWithStatus("SOLVED")) {
    const cutoff = new Date(now.getTime() - (await autoCloseDays(organizationId)) * DAY_MS);
    for (const conversationId of await solvedBefore(organizationId, cutoff)) {
      const move = await inAutoStatusTransaction(async (tx) => {
        const age = await lockTicketAge(tx, conversationId);
        if (age?.status !== "SOLVED" || !age.solvedAt || age.solvedAt >= cutoff) return null;
        const result = await applyTicketEvent(tx, conversationId, { type: "auto_close" }, now);
        return result ? moveOf(result) : null;
      });
      await settle(outcome, conversationId, move);
    }
  }
  return outcome;
}

/** One run of `helpdesk.pending-auto-solve`. `now` is the clock a test controls. */
export async function runPendingAutoSolve(now: Date = new Date()): Promise<AutoStatusOutcome> {
  const outcome: AutoStatusOutcome = { moved: [], skipped: 0 };
  for (const organizationId of await organizationsWithStatus("PENDING")) {
    const days = await pendingAutoSolveDays(organizationId);
    if (days === 0) continue;
    const cutoff = new Date(now.getTime() - days * DAY_MS);
    for (const conversationId of await pendingQuietBefore(organizationId, cutoff)) {
      const written = await inAutoStatusTransaction(async (tx) => {
        const age = await lockTicketAge(tx, conversationId);
        const quiet =
          age?.status === "PENDING" &&
          age.updatedAt < cutoff &&
          (age.lastAgentMessageAt === null || age.lastAgentMessageAt < cutoff);
        if (!quiet) return null;
        const result = await applyTicketEvent(tx, conversationId, { type: "auto_solve" }, now);
        const move = result ? moveOf(result) : null;
        if (!move) return null;
        const { message } = await appendMessageInTransaction(tx, {
          conversationId,
          kind: "EVENT",
          visibility: "INTERNAL",
          author: { type: "SYSTEM" },
          event: { type: "ticket_status", from: move.from, to: move.to, reason: "auto_solve" },
          channel: "system",
        });
        return { move, message };
      });
      await settle(outcome, conversationId, written?.move ?? null, written?.message);
      if (written) await tellRequester(conversationId, now);
    }
  }
  return outcome;
}

/** After the commit: the thread's event, the desk's ticket, and the count. */
async function settle(
  outcome: AutoStatusOutcome,
  conversationId: string,
  move: TicketMove | null,
  message?: HelpdeskMessageRow,
) {
  if (!move) {
    outcome.skipped += 1;
    return;
  }
  outcome.moved.push(conversationId);
  if (message) await publishAndMark(message);
  await publishTicketChanged(conversationId, { moved: move });
}

/**
 * The requester's email, after the move committed. Keyed by the conversation
 * and the time it was solved, so a rerun sends once. A failure is logged and
 * not retried: the move stands, and the requester sees it in the thread.
 */
async function tellRequester(conversationId: string, now: Date): Promise<void> {
  try {
    const conversation = await findNoticeConversation(conversationId);
    if (!conversation?.ticket) return;
    const ticket = {
      ticketNumber: String(conversation.ticket.number),
      subject: conversation.ticket.subject,
      conversationId: conversation.id,
      organizationId: conversation.organizationId,
    };
    const keyed = {
      onlyKinds: ["email" as const],
      dedupeKey: `auto-solved:${conversation.id}:${now.toISOString()}`,
      origin: { type: "helpdesk_conversation", id: conversation.id },
    };
    if (conversation.requesterUserId) {
      await notify(TICKET_AUTO_SOLVED_EVENT, ticket, {
        ...keyed,
        accounts: conversation.requesterUserId,
      });
      return;
    }
    if (!conversation.requesterEmail) return;
    // A guest's email carries a new link, settled after the send (C10's rule):
    // a delivered email's link ends the older ones; one that went nowhere ends
    // only itself.
    const link = await mintPendingGuestLink(conversation.id, now);
    if (!link) return;
    const sent: NotifyOutcome = await notify(
      TICKET_AUTO_SOLVED_GUEST_EVENT,
      { ...ticket, ticketUrl: link.ticketUrl, linkDays: String(link.linkDays) },
      {
        ...keyed,
        // The address is the conversation's, read here.
        anonymous: {
          address: conversation.requesterEmail,
          originType: "helpdesk_conversation",
          originId: conversation.id,
          ...(conversation.requesterLocale ? { locale: conversation.requesterLocale } : {}),
        },
      },
    );
    await settleGuestLink(link, sent.accepted > 0, now);
  } catch (error) {
    logger.warn(
      { conversationId, error: (error as Error).message },
      "helpdesk auto-solve: the requester's email was not sent",
    );
  }
}
