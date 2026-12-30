import type { AgentStatus } from "../../../models/helpdesk/admin-agent.schemas.js";
import { findAgentProfiles } from "../../../repositories/helpdesk/agent-profile.repository.js";
import {
  departmentOfOrganization,
  findActiveTeams,
  findOperatorCandidateIds,
  findOperatorNames,
} from "../../../repositories/helpdesk/operator.repository.js";
import { findTeamMemberIds } from "../../../repositories/helpdesk/routing.repository.js";
import { ForbiddenError, NotFoundError } from "../../../utils/app-error.js";
import { canTakeChat, teamCanTakeChat } from "../chat/lifecycle/availability.js";
import { chatRoomsOf, type ChatLimitSource } from "../chat/routing/capacity.js";
import { visibleConversationOrThrow } from "../core/conversation.service.js";
import type { OperatorScope } from "../core/operator-scope.js";
import { asLocaleMap } from "./agent.service.js";
import { canWorkIn } from "./assignment.service.js";
import { presentAmong } from "./presence.service.js";

/**
 * "Who can take this?" (#183): the transfer's and the assignment's picker,
 * `GET /admin/helpdesk/operators`.
 *
 * ## One definition with the actions
 *
 * The picker decides nothing of its own. Each answer is the function the
 * action it stands for decides with:
 *
 * - **Listed:** `canWorkIn` for the team it would end up in, the test
 *   `assign` refuses with 422 `helpdesk.assignee_not_eligible`. Whoever is
 *   listed, `POST …/assign` accepts from a holder of `helpdesk:assign`;
 *   whoever is not, it refuses. An agent handing over the chat they serve is
 *   held to the two tests below, on that route as on the transfer.
 * - **`takesChatNow`:** `canTakeChat`, the test `POST …/transfer` refuses an
 *   agent with (422 `helpdesk.transfer_target_unavailable`): ONLINE, present,
 *   able to work it there, under their limit.
 * - **`team.takesChatNow`:** `teamCanTakeChat`, the transfer's test for a
 *   team, with the caller left out as the transfer leaves them out.
 *
 * The load and the limit shown are D5's (`chatRoomsOf`): the operator's own
 * limit, else the team's, else 3, the one routing, a claim and the transfer
 * count against (`availability.ts` reads it too). A row shown full is never
 * `takesChatNow`.
 *
 * Nothing here filters by `reachableOperators` (C10): that drops the actor
 * and whoever is watching the conversation, which is a rule for a notice, not
 * for who may take it.
 *
 * ## Bounded and paged
 *
 * The candidates are the team's members, or for a conversation with no team
 * the organisation's operators (whoever holds a role there, never its
 * customers). Each is narrowed by `canWorkIn`, so the total is exact; the
 * state of the page alone is read.
 */

export interface OperatorQuery {
  conversationId?: string;
  departmentId?: string;
  page: number;
  pageSize: number;
}

export interface OperatorRow {
  id: string;
  firstName: string | null;
  lastName: string | null;
  displayName: string | null;
  status: AgentStatus;
  present: boolean;
  takesChatNow: boolean;
  chat: { load: number; limit: number; limitSource: ChatLimitSource };
}

export interface OperatorList {
  operators: OperatorRow[];
  /** The team a conversation would be worked in; null: none. */
  departmentId: string | null;
  /** For a team: whether somebody on it other than the caller can take a chat now. */
  team: { id: string; takesChatNow: boolean } | null;
  total: number;
  page: number;
  pageSize: number;
}

const departmentNotFound = () => new NotFoundError({ messageKey: "department.not_found" });

/** The team the picker is for: the one named, else the conversation's; and the conversation's organisation. */
async function targetOf(
  scope: OperatorScope,
  query: Pick<OperatorQuery, "conversationId" | "departmentId">,
): Promise<string | null> {
  let departmentId: string | null = null;
  if (query.conversationId !== undefined) {
    const visible = await visibleConversationOrThrow(scope, query.conversationId);
    // The actions refuse another organisation's conversation; so does the picker.
    if (visible.organizationId !== scope.orgId) {
      throw new ForbiddenError({ messageKey: "helpdesk.cross_organization_write" });
    }
    departmentId = visible.departmentId;
  }
  if (query.departmentId !== undefined) {
    if (!(await departmentOfOrganization(scope.orgId, query.departmentId))) {
      throw departmentNotFound();
    }
    departmentId = query.departmentId;
  }
  return departmentId;
}

/** `GET /admin/helpdesk/operators` (above). */
export async function listOperators(
  scope: OperatorScope,
  atRoot: boolean,
  query: OperatorQuery,
): Promise<OperatorList> {
  // The route asks the desk's read; offering whom to hand work to is working it.
  if (!scope.work) throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  const departmentId = await targetOf(scope, query);
  const organizationId = scope.orgId;
  const candidates =
    departmentId === null
      ? await findOperatorCandidateIds(organizationId, atRoot)
      : await findTeamMemberIds(departmentId);
  const eligible: string[] = [];
  for (const userId of candidates) {
    if (await canWorkIn(userId, organizationId, departmentId)) eligible.push(userId);
  }

  const names = await findOperatorNames(eligible);
  const ordered = [...eligible].sort((a, b) => {
    const x = names.get(a);
    const y = names.get(b);
    const byName = `${x?.firstName ?? ""} ${x?.lastName ?? ""}`.localeCompare(
      `${y?.firstName ?? ""} ${y?.lastName ?? ""}`,
    );
    return byName !== 0 ? byName : a < b ? -1 : a > b ? 1 : 0;
  });
  const start = (query.page - 1) * query.pageSize;
  const page = ordered.slice(start, start + query.pageSize);

  const [profiles, present, rooms] = await Promise.all([
    findAgentProfiles(organizationId, page),
    presentAmong(organizationId, page),
    chatRoomsOf(undefined, organizationId, departmentId, page),
  ]);
  const profileOf = new Map(profiles.map((p) => [p.userId, p]));
  const operators: OperatorRow[] = [];
  for (const id of page) {
    const name = names.get(id);
    const room = rooms.get(id)!;
    operators.push({
      id,
      firstName: name?.firstName ?? null,
      lastName: name?.lastName ?? null,
      displayName: profileOf.get(id)?.displayName ?? null,
      status: profileOf.get(id)?.status ?? "OFFLINE",
      present: present.has(id),
      takesChatNow: await canTakeChat(organizationId, id, departmentId),
      chat: { load: room.load, limit: room.capacity, limitSource: room.source },
    });
  }

  return {
    operators,
    departmentId,
    team:
      departmentId === null
        ? null
        : {
            id: departmentId,
            takesChatNow: await teamCanTakeChat(organizationId, departmentId, scope.userId),
          },
    total: ordered.length,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/**
 * `GET /admin/helpdesk/departments`: the teams a conversation may be moved to,
 * for the same people the picker answers. The assignment and the transfer take
 * an active team of the organisation and no other, so no other is listed.
 */
export async function listTeams(scope: OperatorScope) {
  if (!scope.work) throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  const teams = await findActiveTeams(scope.orgId);
  return { departments: teams.map(({ id, name }) => ({ id, name: asLocaleMap(name) })) };
}
