import { ValidationError } from "../../../../utils/app-error.js";
import { findAgentProfile } from "../../../../repositories/helpdesk/agent-profile.repository.js";
import { canWorkIn } from "../../routing/assignment.service.js";
import { presentAmong } from "../../routing/presence.service.js";
import { candidatesFor } from "../../routing/routing.service.js";
import { chatRoomsOf, hasRoom } from "../routing/capacity.js";

/**
 * Who can take a chat now (#183 D6, `livechat-technical.md` §4.6 steps 2–3):
 * the reading a transfer and a reopen need, built on C8's routing reads, not a
 * second definition of them.
 *
 * An operator can take a chat when they declared themselves ONLINE in the
 * organisation, their heartbeat is present (C8, Redis), they can work it there
 * (`helpdesk:work`, and the team it is in), and they serve fewer chats than
 * their limit. The limit is routing's and a claim's (D5's `chatRoomsOf`): the
 * operator's own, else that of the team the chat goes to, else 3. One setting,
 * one meaning: a null own limit is never "no limit" here. Whoever holds
 * `helpdesk:assign` and means to go past it assigns (`POST …/assign`), which
 * does not count it for them; an agent handing over the chat they serve by the
 * same route meets the test below, as the transfer does.
 */

/** 422 `helpdesk.transfer_target_unavailable` on the field that named who cannot take it now. */
export const targetUnavailable = (field: string) =>
  new ValidationError(
    { [field]: "helpdesk.transfer_target_unavailable" },
    { messageKey: "helpdesk.transfer_target_unavailable" },
  );

/** Whether `userId` can take a chat of `organizationId` in `departmentId` now (above). */
export async function canTakeChat(
  organizationId: string,
  userId: string,
  departmentId: string | null,
): Promise<boolean> {
  const profile = await findAgentProfile(organizationId, userId);
  if (profile?.status !== "ONLINE") return false;
  if (!(await presentAmong(organizationId, [userId])).has(userId)) return false;
  if (!(await canWorkIn(userId, organizationId, departmentId))) return false;
  const room = (await chatRoomsOf(undefined, organizationId, departmentId, [userId])).get(userId)!;
  return hasRoom(room);
}

/**
 * Whether somebody on the team other than `except` (the operator handing the
 * chat over) can take a chat now: §4.6's "at least one available agent".
 */
export async function teamCanTakeChat(
  organizationId: string,
  departmentId: string,
  except: string | null,
): Promise<boolean> {
  const others = (await candidatesFor(organizationId, departmentId))
    .map((candidate) => candidate.userId)
    .filter((userId) => userId !== except);
  if (others.length === 0) return false;
  const rooms = await chatRoomsOf(undefined, organizationId, departmentId, others);
  return [...rooms.values()].some(hasRoom);
}
