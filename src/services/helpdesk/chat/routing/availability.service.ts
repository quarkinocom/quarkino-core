import type { FastifyBaseLogger } from "fastify";
import { logger as processLogger } from "../../../../lib/logger.js";
import {
  countQueuedChats,
  findOnlineOperatorIds,
  findTeamChatSettings,
} from "../../../../repositories/helpdesk/chat-routing.repository.js";
import { canWorkIn } from "../../routing/assignment.service.js";
import { presentAmong } from "../../routing/presence.service.js";
import { candidatesFor } from "../../routing/routing.service.js";
import { isOpenAt, nextOpening, validateCalendar } from "../../sla/calendar.js";
import { chatRoomsOf, hasRoom, type ChatRoom } from "./capacity.js";

/**
 * Whether a team takes live chats now (#183 D5, `livechat-technical.md` §4.4,
 * §6): `online`, `busy` or `offline`, and why it is offline.
 *
 * - **offline** when the team is inactive, outside its office hours (its
 *   settings' `officeHours`, a business calendar; none is always open), when
 *   nobody is available to take a chat, or when everybody available is at
 *   their limit and the queue already holds `maxQueueLength` chats;
 * - **busy** when somebody is available but everybody is at their limit and
 *   the queue has room: a new chat waits;
 * - **online** when somebody available has room.
 *
 * "Available" is C8's: ONLINE, present (a live heartbeat), and allowed to work
 * the team's conversations. A chat with no team asks the same of every
 * operator of the organisation who may work its unrouted conversations.
 *
 * It is a reading, not a promise: presence lives in Redis and moves under it.
 * What is decided on it (a chat started live, one converted offline) is
 * decided again under the conversation's lock where it matters.
 */

export type ChatAvailabilityState = "online" | "busy" | "offline";

export type OfflineReason = "team_inactive" | "outside_hours" | "nobody_available" | "queue_full";

export interface ChatAvailability {
  state: ChatAvailabilityState;
  /** Why it is offline; absent otherwise. */
  reason?: OfflineReason;
  /** When the office hours next open, while they are closed; null when they never do. */
  opensAt?: string | null;
}

/** What the decision reads, gathered by {@link teamChatAvailability}. Pure from here. */
export interface AvailabilityInputs {
  teamActive: boolean;
  /** False outside the team's office hours. */
  open: boolean;
  /** The available operators' rooms. */
  rooms: readonly Pick<ChatRoom, "load" | "capacity">[];
  /** Chats waiting in the queue now. */
  queued: number;
  /** Null: no limit. */
  maxQueueLength: number | null;
}

export function decideAvailability(i: AvailabilityInputs): ChatAvailability {
  if (!i.teamActive) return { state: "offline", reason: "team_inactive" };
  if (!i.open) return { state: "offline", reason: "outside_hours" };
  if (i.rooms.length === 0) return { state: "offline", reason: "nobody_available" };
  if (i.rooms.some(hasRoom)) return { state: "online" };
  if (i.maxQueueLength !== null && i.queued >= i.maxQueueLength) {
    return { state: "offline", reason: "queue_full" };
  }
  return { state: "busy" };
}

/** The operators of the organisation available for a chat with no team. */
async function availableForUnrouted(organizationId: string): Promise<string[]> {
  const online = await findOnlineOperatorIds(organizationId);
  const present = await presentAmong(organizationId, online);
  const out: string[] = [];
  for (const userId of online) {
    if (present.has(userId) && (await canWorkIn(userId, organizationId, null))) out.push(userId);
  }
  return out;
}

/**
 * Whether a chat for `departmentId` (null: no team) of the organisation is
 * taken now. `ignoreHours` asks only whether anybody is there to take it.
 */
export async function teamChatAvailability(
  organizationId: string,
  departmentId: string | null,
  now: Date = new Date(),
  log: FastifyBaseLogger = processLogger,
  options: { ignoreHours?: boolean } = {},
): Promise<ChatAvailability> {
  let teamActive = true;
  let open = true;
  let opensAt: string | null | undefined;
  let maxQueueLength: number | null = null;
  let available: string[];

  if (departmentId === null) {
    available = await availableForUnrouted(organizationId);
  } else {
    const team = await findTeamChatSettings(undefined, organizationId, departmentId);
    // A team that is not the organisation's takes no chat of it.
    if (!team) return { state: "offline", reason: "team_inactive" };
    teamActive = team.isActive;
    maxQueueLength = team.maxQueueLength;
    if (team.officeHours !== null && !options.ignoreHours) {
      const checked = validateCalendar(team.officeHours);
      if (checked.ok) {
        open = isOpenAt(checked.calendar, now);
        if (!open) opensAt = nextOpening(checked.calendar, now)?.toISOString() ?? null;
      } else {
        // Written through the settings' validation, so this is a row edited by hand: read as
        // always open rather than turning every visitor away, and say so.
        log.warn(
          { organizationId, departmentId },
          "helpdesk office hours unreadable; read as open",
        );
      }
    }
    available =
      teamActive && open
        ? (await candidatesFor(organizationId, departmentId)).map((c) => c.userId)
        : [];
  }

  const rooms =
    available.length === 0
      ? []
      : [...(await chatRoomsOf(undefined, organizationId, departmentId, available)).values()];
  const queued =
    rooms.length > 0 && !rooms.some(hasRoom)
      ? await countQueuedChats(organizationId, departmentId)
      : 0;
  const decided = decideAvailability({ teamActive, open, rooms, queued, maxQueueLength });
  return decided.reason === "outside_hours" && opensAt !== undefined
    ? { ...decided, opensAt }
    : decided;
}
