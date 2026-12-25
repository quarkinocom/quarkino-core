import type { Prisma } from "../../../../generated/prisma/client.js";
import {
  countActiveChats,
  findOwnChatLimits,
  findTeamChatSettings,
  lockOperatorChats,
} from "../../../../repositories/helpdesk/chat-routing.repository.js";
import { ConflictError } from "../../../../utils/app-error.js";

/**
 * How many chats an operator serves at once (#183 D5, `livechat-technical.md`
 * §4.2, `shared-foundations.md` §9): their ACTIVE sessions in the
 * organisation, against their limit.
 *
 * The limit is the operator's own (`HelpdeskAgentProfile.maxConcurrentChats`),
 * else the team's (`HelpdeskDepartmentSettings.maxConcurrentChats`), else
 * {@link DEFAULT_CHAT_CAPACITY}. Load counts every ACTIVE chat they serve in
 * the organisation, whichever team it came from: one person has one pair of
 * hands.
 */

type Tx = Prisma.TransactionClient;

/** The limit when neither the operator nor the team names one (`shared-foundations.md` §9). */
export const DEFAULT_CHAT_CAPACITY = 3;

/** Where a limit comes from: the operator's own, the team's, or {@link DEFAULT_CHAT_CAPACITY}. */
export type ChatLimitSource = "own" | "team" | "default";

export interface ChatRoom {
  /** ACTIVE chats they serve in the organisation now. */
  load: number;
  /** The most they may serve at once. */
  capacity: number;
  /** Which of the three the limit is (#183: the picker and the agent's status say so). */
  source: ChatLimitSource;
}

/** The limit, and where it comes from, for an own limit and a team's (null: none set). */
export function chatLimitOf(
  own: number | null | undefined,
  team: number | null | undefined,
): { capacity: number; source: ChatLimitSource } {
  if (own !== null && own !== undefined) return { capacity: own, source: "own" };
  if (team !== null && team !== undefined) return { capacity: team, source: "team" };
  return { capacity: DEFAULT_CHAT_CAPACITY, source: "default" };
}

/** Each operator's load and limit for a chat of `departmentId` (null: no team). */
export async function chatRoomsOf(
  db: Tx | undefined,
  organizationId: string,
  departmentId: string | null,
  userIds: readonly string[],
): Promise<Map<string, ChatRoom>> {
  const [load, own, team] = await Promise.all([
    countActiveChats(db, organizationId, userIds),
    findOwnChatLimits(db, organizationId, userIds),
    departmentId === null
      ? Promise.resolve(null)
      : findTeamChatSettings(db, organizationId, departmentId),
  ]);
  return new Map(
    userIds.map((id) => [
      id,
      { load: load.get(id) ?? 0, ...chatLimitOf(own.get(id), team?.maxConcurrentChats) },
    ]),
  );
}

/** Whether there is room for one more. */
export const hasRoom = (room: Pick<ChatRoom, "load" | "capacity">): boolean =>
  room.load < room.capacity;

/**
 * Refuse, with 409 `helpdesk.over_capacity`, a chat for an operator already
 * serving their limit. Takes the operator's chat lock first and holds it to
 * the end of `tx`, so two chats handed to one operator at once are counted one
 * after the other: the second counts the first.
 */
export async function assertRoomFor(
  tx: Tx,
  organizationId: string,
  departmentId: string | null,
  userId: string,
): Promise<void> {
  await lockOperatorChats(tx, organizationId, userId);
  const room = (await chatRoomsOf(tx, organizationId, departmentId, [userId])).get(userId)!;
  if (!hasRoom(room)) {
    throw new ConflictError({
      messageKey: "helpdesk.over_capacity",
      params: { capacity: room.capacity },
      details: { load: room.load, capacity: room.capacity },
    });
  }
}
