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

export interface ChatRoom {
  /** ACTIVE chats they serve in the organisation now. */
  load: number;
  /** The most they may serve at once. */
  capacity: number;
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
  const teamLimit = team?.maxConcurrentChats ?? DEFAULT_CHAT_CAPACITY;
  return new Map(
    userIds.map((id) => [id, { load: load.get(id) ?? 0, capacity: own.get(id) ?? teamLimit }]),
  );
}

/** Whether there is room for one more. */
export const hasRoom = (room: ChatRoom): boolean => room.load < room.capacity;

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
