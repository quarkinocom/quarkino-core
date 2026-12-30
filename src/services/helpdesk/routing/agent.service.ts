import type { FastifyBaseLogger } from "fastify";
import type { AgentStatus } from "../../../models/helpdesk/admin-agent.schemas.js";
import {
  findAgentProfile,
  writeAgentStatus,
  type AgentProfileRow,
} from "../../../repositories/helpdesk/agent-profile.repository.js";
import { findRoutingDepartments } from "../../../repositories/helpdesk/routing.repository.js";
import { departmentsOf } from "../../department/department.service.js";
import { chatRoomsOf, type ChatLimitSource } from "../chat/routing/capacity.js";
import type { OperatorScope } from "../core/operator-scope.js";
import {
  HEARTBEAT_INTERVAL_SECONDS,
  HEARTBEAT_TTL_SECONDS,
  beat,
  lastHeartbeat,
} from "./presence.service.js";
import { requestRouting } from "./triggers.js";

/**
 * The operator's own place on the helpdesk (#182 C8, D-011 §5.5, §9.1):
 * `GET /admin/helpdesk/me`, `POST /me/heartbeat`, `PUT /me/status`.
 *
 * Routing reads two things about an operator here, and the operator writes
 * both: the status they DECLARE (ONLINE, AWAY, OFFLINE; a row of
 * `HelpdeskAgentProfile`), and whether they are PRESENT (a heartbeat, in
 * Redis only). They are available to routing when both say so and they hold
 * `helpdesk:work` in the acting organisation.
 *
 * Becoming available (declaring ONLINE while present, or a first heartbeat
 * while ONLINE) asks routing to pass over each of their teams at once, rather
 * than at the next sweep.
 */

type LocaleMap = Record<string, string>;

export interface AgentView {
  userId: string;
  organizationId: string;
  status: AgentStatus;
  statusChangedAt: string | null;
  displayName: string | null;
  present: boolean;
  lastHeartbeatAt: string | null;
  available: boolean;
  heartbeat: { intervalSeconds: number; ttlSeconds: number };
  departments: {
    id: string;
    key: string;
    name: LocaleMap;
    isLead: boolean;
    chat: { limit: number; limitSource: ChatLimitSource };
  }[];
  chat: { load: number; own: number | null; limit: number; limitSource: ChatLimitSource };
}

/** A team's name in each language it was given one. */
export function asLocaleMap(value: unknown): LocaleMap {
  const out: LocaleMap = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [locale, text] of Object.entries(value)) {
      if (typeof text === "string") out[locale] = text;
    }
  }
  return out;
}

async function viewOf(
  scope: OperatorScope,
  profile: AgentProfileRow | null,
  heartbeatAt: Date | null,
): Promise<AgentView> {
  const [teams, leads] = await Promise.all([
    findRoutingDepartments(scope.orgId, scope.departmentIds),
    departmentsOf(scope.userId, scope.orgId, { leadOnly: true }),
  ]);
  // #183: D5's capacity, as routing and a claim count it: for no team, and per team.
  const roomIn = async (departmentId: string | null) =>
    (await chatRoomsOf(undefined, scope.orgId, departmentId, [scope.userId])).get(scope.userId)!;
  const unrouted = await roomIn(null);
  const perTeam = new Map(
    await Promise.all(teams.map(async (t) => [t.id, await roomIn(t.id)] as const)),
  );
  const status = profile?.status ?? "OFFLINE";
  return {
    userId: scope.userId,
    organizationId: scope.orgId,
    status,
    statusChangedAt: profile ? profile.statusChangedAt.toISOString() : null,
    displayName: profile?.displayName ?? null,
    present: heartbeatAt !== null,
    lastHeartbeatAt: heartbeatAt?.toISOString() ?? null,
    available: status === "ONLINE" && heartbeatAt !== null && scope.work,
    heartbeat: { intervalSeconds: HEARTBEAT_INTERVAL_SECONDS, ttlSeconds: HEARTBEAT_TTL_SECONDS },
    departments: teams.map((t) => ({
      id: t.id,
      key: t.key,
      name: asLocaleMap(t.name),
      isLead: leads.includes(t.id),
      chat: { limit: perTeam.get(t.id)!.capacity, limitSource: perTeam.get(t.id)!.source },
    })),
    chat: {
      load: unrouted.load,
      own: unrouted.source === "own" ? unrouted.capacity : null,
      limit: unrouted.capacity,
      limitSource: unrouted.source,
    },
  };
}

/** Ask routing to look at each of the operator's teams: they have just become available. */
async function routeTeamsOf(scope: OperatorScope): Promise<void> {
  if (!scope.work) return;
  for (const departmentId of scope.departmentIds) {
    await requestRouting({ organizationId: scope.orgId, departmentId });
  }
}

export async function getAgent(scope: OperatorScope): Promise<{ agent: AgentView }> {
  const [profile, heartbeatAt] = await Promise.all([
    findAgentProfile(scope.orgId, scope.userId),
    lastHeartbeat(scope.orgId, scope.userId),
  ]);
  return { agent: await viewOf(scope, profile, heartbeatAt) };
}

/** One heartbeat (204). Writes Redis only; the first one of a stretch while ONLINE routes. */
export async function heartbeatAgent(scope: OperatorScope): Promise<void> {
  const { arrived } = await beat(scope.orgId, scope.userId);
  if (!arrived) return;
  const profile = await findAgentProfile(scope.orgId, scope.userId);
  if (profile?.status === "ONLINE") await routeTeamsOf(scope);
}

/** Declare a status; the same one again changes nothing, and keeps when it began. */
export async function setAgentStatus(
  scope: OperatorScope,
  status: AgentStatus,
  _logger?: FastifyBaseLogger,
): Promise<{ agent: AgentView }> {
  const { before, after } = await writeAgentStatus(scope.orgId, scope.userId, status, new Date());
  const heartbeatAt = await lastHeartbeat(scope.orgId, scope.userId);
  if (status === "ONLINE" && before !== "ONLINE" && heartbeatAt !== null) {
    await routeTeamsOf(scope);
  }
  return { agent: await viewOf(scope, after, heartbeatAt) };
}
