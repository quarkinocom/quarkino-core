import type { FastifyBaseLogger } from "fastify";
import { touchLastAssigned } from "../../../../repositories/helpdesk/agent-profile.repository.js";
import {
  findQueuedChats,
  type QueuedChat,
} from "../../../../repositories/helpdesk/chat-routing.repository.js";
import { inRoutingTransaction } from "../../../../repositories/helpdesk/routing.repository.js";
import { AppError } from "../../../../utils/app-error.js";
import { operatorScopeIn } from "../../core/operator-scope.js";
import { assign, settleMove } from "../../routing/assignment.service.js";
import { releasersOf } from "../../routing/presence.service.js";
import type { RoutingCandidate, RoutingStrategy } from "../../routing/strategies.js";
import { requestRouting } from "../../routing/triggers.js";
import { chatRoomsOf, hasRoom, type ChatRoom } from "./capacity.js";

/**
 * Live chats in the routing pass (#183 D5, `livechat-technical.md` §4.2): the
 * team's waiting chats, handed out by the team's strategy to the operators
 * with room for one more.
 *
 * C8's pass (`routing/routing.service.ts`) calls {@link routeChatQueue} under
 * the department's lock, before it hands out the team's other conversations,
 * which leave the chats out. A chat differs from a ticket in what makes an
 * operator a candidate: the same team, ONLINE, present and allowed to work it
 * (C8's candidates), AND under their chat limit, with `load` the chats they
 * serve, so `least_loaded` balances chats by chats.
 *
 * The hand-out is the same assignment as a ticket's (`assign`, by the system,
 * only if nobody owns it), and the assignment moves the session
 * (`session-moves.ts`), which counts the operator's chats again under their
 * lock: the room read here is what the pass chooses by, never what it trusts.
 */

/** The most chats one pass hands out; the rest wait for the next. */
export const CHAT_PASS_LIMIT = 200;

export interface ChatPass {
  organizationId: string;
  departmentId: string;
  only?: string;
  notTo?: string;
}

export interface ChatPassOutcome {
  assigned: number;
  waiting: number;
}

/** A seam for the race tests: called once the first candidate is chosen, before its write. */
export interface ChatPassHooks {
  afterPick?: () => Promise<void>;
}

/** What a hand-out came to: written, the chat taken meanwhile, or the operator out of room or right. */
type HandOut = "assigned" | "taken" | "unfit";

const REFUSED_AS: Record<string, HandOut> = {
  "helpdesk.already_claimed": "taken",
  "helpdesk.assignee_not_eligible": "unfit",
  "helpdesk.over_capacity": "unfit",
};

/** Hand one chat to `userId`, if nobody owns it and they still have room. */
async function handOutChat(
  chat: QueuedChat,
  userId: string,
  log: FastifyBaseLogger,
): Promise<HandOut> {
  const at = new Date();
  try {
    const move = await inRoutingTransaction(async (tx) => {
      const made = await assign(tx, chat.id, {
        assigneeId: userId,
        by: "system",
        onlyIfUnassigned: true,
      });
      if (made.changed) await touchLastAssigned(tx, chat.organizationId, userId, at);
      return made;
    });
    await settleMove(move, log);
    return move.changed ? "assigned" : "taken";
  } catch (error) {
    const refused = error instanceof AppError ? REFUSED_AS[error.messageKey ?? ""] : undefined;
    if (refused) return refused;
    throw error;
  }
}

/**
 * Hand out the team's waiting chats. `candidates` are C8's for the team
 * (present, ONLINE, allowed to work it); only those with room are offered,
 * each with the chats they serve as their load.
 */
export async function routeChatQueue(
  pass: ChatPass,
  strategy: RoutingStrategy,
  candidates: () => Promise<RoutingCandidate[]>,
  log: FastifyBaseLogger,
  hooks: ChatPassHooks = {},
): Promise<ChatPassOutcome> {
  const queue = await findQueuedChats(pass.organizationId, pass.departmentId, {
    limit: CHAT_PASS_LIMIT,
    ...(pass.only ? { only: pass.only } : {}),
  });
  if (queue.length === 0) return { assigned: 0, waiting: 0 };

  const eligible = await candidates();
  const rooms = await chatRoomsOf(
    undefined,
    pass.organizationId,
    pass.departmentId,
    eligible.map((c) => c.userId),
  );
  const pool = new Map<string, RoutingCandidate & { room: ChatRoom }>();
  for (const c of eligible) {
    const room = rooms.get(c.userId)!;
    if (hasRoom(room)) pool.set(c.userId, { ...c, load: room.load, room });
  }
  const releasers = await releasersOf(queue.map((c) => c.id));

  let assigned = 0;
  let waiting = 0;
  let first = true;
  for (const chat of queue) {
    const releaser = releasers.get(chat.id);
    const offered = [...pool.values()].filter(
      (c) => c.userId !== pass.notTo && c.userId !== releaser,
    );
    const picked = offered.length > 0 ? strategy.pick(offered, chat) : null;
    const candidate = picked === null ? undefined : pool.get(picked);
    if (!candidate) {
      waiting += 1;
      continue;
    }
    if (first) {
      first = false;
      await hooks.afterPick?.();
    }
    const handed = await handOutChat(chat, candidate.userId, log);
    if (handed === "assigned") {
      assigned += 1;
      const room = { load: candidate.room.load + 1, capacity: candidate.room.capacity };
      if (hasRoom(room)) {
        pool.set(candidate.userId, {
          ...candidate,
          load: room.load,
          room,
          lastAssignedAt: new Date(),
        });
      } else {
        pool.delete(candidate.userId);
      }
    } else {
      waiting += 1;
      // Out of room (a claim of their own got there first) or of right: offer them no more.
      if (handed === "unfit") pool.delete(candidate.userId);
    }
  }
  return { assigned, waiting };
}

/**
 * An operator's chat slot freed (#183 D5): a chat they served ended or left
 * them. Asks routing to pass over each of their teams in the organisation, so
 * the next waiting chat reaches them without waiting for the sweep. For the
 * session lifecycle (D6) to call after its commit. Never throws.
 */
export async function chatSlotFreed(organizationId: string, userId: string): Promise<void> {
  const scope = await operatorScopeIn(userId, organizationId).catch(() => null);
  if (!scope?.work) return;
  for (const departmentId of scope.departmentIds) {
    await requestRouting({ organizationId, departmentId });
  }
}
