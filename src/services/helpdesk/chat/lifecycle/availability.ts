import {
  countActiveChats,
  findChatLimit,
} from "../../../../repositories/helpdesk/chat-lifecycle.repository.js";
import { findAgentProfile } from "../../../../repositories/helpdesk/agent-profile.repository.js";
import { canWorkIn } from "../../routing/assignment.service.js";
import { presentAmong } from "../../routing/presence.service.js";
import { candidatesFor } from "../../routing/routing.service.js";

/**
 * Who can take a chat now (#183 D6, `livechat-technical.md` §4.6 steps 2–3):
 * the reading a transfer and a reopen need, built on C8's routing reads, not a
 * second definition of them.
 *
 * An operator can take a chat when they declared themselves ONLINE in the
 * organisation, their heartbeat is present (C8, Redis), they can work it there
 * (`helpdesk:work`, and the team it is in), and they serve fewer chats than
 * their own limit. A limit is counted only where the operator set one:
 * routing's capacity, with its department and organisation defaults, is D5's,
 * and this reads no default it does not own.
 */

/** Whether the operator is under their own chat limit (none set: always). */
async function underLimit(organizationId: string, userId: string): Promise<boolean> {
  const limit = await findChatLimit(organizationId, userId);
  if (limit === null) return true;
  return (await countActiveChats(organizationId, userId)) < limit;
}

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
  return underLimit(organizationId, userId);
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
  for (const candidate of await candidatesFor(organizationId, departmentId)) {
    if (candidate.userId === except) continue;
    if (await underLimit(organizationId, candidate.userId)) return true;
  }
  return false;
}
