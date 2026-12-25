import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { sqlForOrg, whereForOrg } from "../../services/authz/scope.js";

/**
 * What routing reads and writes (#182 C8, `shared-foundations.md` §9): a
 * department's settings, its queue, its members and their load, and the
 * conversations an owner who left still holds.
 *
 * 🔒 Nothing here answers a reader. The routing pass and the departed-member
 * sweep run in the worker and own their decisions; every conversation they
 * move goes through the assignment service, which locks it and writes under
 * the precondition it read. A department is always found by id AND
 * organisation, so an id from another organisation is one that does not exist.
 */

type Tx = Prisma.TransactionClient;

/** Long enough for an assignment queued behind an append on the same row. */
const ROUTING_TX = { maxWait: 10_000, timeout: 10_000 } as const;

/** Run `work` in one transaction. */
export function inRoutingTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(work, ROUTING_TX);
}

// --- a department and its settings --------------------------------------------

export interface RoutingDepartment {
  id: string;
  organizationId: string;
  key: string;
  name: Prisma.JsonValue;
  isActive: boolean;
}

/** The organisation's department with this id, or null (another organisation's too). */
export function findRoutingDepartment(
  organizationId: string,
  departmentId: string,
): Promise<RoutingDepartment | null> {
  return prisma.department.findFirst({
    where: { id: departmentId, ...whereForOrg("own_org", organizationId) },
    select: { id: true, organizationId: true, key: true, name: true, isActive: true },
  });
}

/** These departments of the organisation, in their sort order. */
export function findRoutingDepartments(
  organizationId: string,
  ids: readonly string[],
): Promise<RoutingDepartment[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.department.findMany({
    where: { id: { in: [...ids] }, ...whereForOrg("own_org", organizationId) },
    select: { id: true, organizationId: true, key: true, name: true, isActive: true },
    orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
  });
}

const SETTINGS_SELECT = {
  routingStrategy: true,
  // #183 D5: the team's live-chat settings.
  officeHours: true,
  maxQueueLength: true,
  maxConcurrentChats: true,
  updatedAt: true,
} as const;

/** What a settings write sets; an absent field keeps what is stored, `officeHours: null` clears it. */
export interface DepartmentSettingsData {
  routingStrategy: string;
  officeHours?: Prisma.InputJsonValue | null;
  maxQueueLength?: number | null;
  maxConcurrentChats?: number | null;
}

export type DepartmentSettingsRow = Prisma.HelpdeskDepartmentSettingsGetPayload<{
  select: typeof SETTINGS_SELECT;
}>;

export function findDepartmentSettings(
  organizationId: string,
  departmentId: string,
): Promise<DepartmentSettingsRow | null> {
  return prisma.helpdeskDepartmentSettings.findFirst({
    where: { departmentId, ...whereForOrg("own_org", organizationId) },
    select: SETTINGS_SELECT,
  });
}

/** Write the settings, creating the row on the first write; answers before and after. */
export function writeDepartmentSettings(
  organizationId: string,
  departmentId: string,
  input: DepartmentSettingsData,
): Promise<{ before: DepartmentSettingsRow | null; after: DepartmentSettingsRow }> {
  const { officeHours, ...rest } = input;
  const data = {
    ...rest,
    ...(officeHours === undefined
      ? {}
      : { officeHours: officeHours === null ? Prisma.DbNull : officeHours }),
  };
  return prisma.$transaction(async (tx) => {
    const key = { organizationId_departmentId: { organizationId, departmentId } };
    const before = await tx.helpdeskDepartmentSettings.findFirst({
      where: { departmentId, ...whereForOrg("own_org", organizationId) },
      select: SETTINGS_SELECT,
    });
    const after = await tx.helpdeskDepartmentSettings.upsert({
      where: key,
      create: { organizationId, departmentId, ...data },
      update: data,
      select: SETTINGS_SELECT,
    });
    return { before, after };
  });
}

// --- the queue --------------------------------------------------------------

export interface QueuedConversation {
  id: string;
  organizationId: string;
  departmentId: string;
  createdAt: Date;
}

/**
 * The department's conversations waiting for an owner: open, not spam,
 * unassigned, with no live chat session, oldest first. `only` narrows it to one conversation.
 */
export function findQueuedConversations(
  organizationId: string,
  departmentId: string,
  options: { only?: string; limit: number },
): Promise<QueuedConversation[]> {
  return prisma.helpdeskConversation.findMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      departmentId,
      isOpen: true,
      isSpam: false,
      assigneeId: null,
      // #183 D5: a live chat is handed out by chat capacity (`chat/routing/`), not here.
      chatSessions: { none: { state: { not: "ENDED" } } },
      ...(options.only ? { id: options.only } : {}),
    },
    select: { id: true, organizationId: true, departmentId: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: options.limit,
  }) as Promise<QueuedConversation[]>;
}

/** Where one conversation is queued, for a pass triggered by it: null when it is not routable. */
export async function findConversationPlace(
  conversationId: string,
): Promise<{ organizationId: string; departmentId: string } | null> {
  const row = await prisma.helpdeskConversation.findUnique({
    where: { id: conversationId },
    select: { organizationId: true, departmentId: true },
  });
  return row?.departmentId
    ? { organizationId: row.organizationId, departmentId: row.departmentId }
    : null;
}

/**
 * The active departments that route automatically and have somebody waiting:
 * what the 30 s sweep passes over. A department without settings is manual,
 * and is never swept.
 */
export function findDepartmentsToRoute(
  manual: string,
): Promise<{ organizationId: string; departmentId: string }[]> {
  return prisma.$queryRaw<{ organizationId: string; departmentId: string }[]>`
    SELECT s.organization_id AS "organizationId", s.department_id AS "departmentId"
      FROM helpdesk_department_settings s
      JOIN departments d ON d.organization_id = s.organization_id AND d.id = s.department_id
     WHERE s.routing_strategy <> ${manual}
       AND d.is_active
       AND EXISTS (
         SELECT 1 FROM helpdesk_conversations c
          WHERE c.organization_id = s.organization_id AND c.department_id = s.department_id
            AND c.is_open AND NOT c.is_spam AND c.assignee_id IS NULL)
     ORDER BY s.organization_id, s.department_id`;
}

/** Everybody on the team, whatever their membership says; the engine asks who may work. */
export async function findTeamMemberIds(departmentId: string): Promise<string[]> {
  const rows = await prisma.departmentMember.findMany({
    where: { departmentId },
    select: { userId: true },
    orderBy: { userId: "asc" },
  });
  return rows.map((row) => row.userId);
}

/** How many open conversations of the organisation each of these operators owns. */
export async function countOpenOwned(
  organizationId: string,
  userIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map(userIds.map((id) => [id, 0]));
  if (userIds.length === 0) return out;
  const rows = await prisma.helpdeskConversation.groupBy({
    by: ["assigneeId"],
    where: {
      ...whereForOrg("own_org", organizationId),
      isOpen: true,
      assigneeId: { in: [...userIds] },
    },
    _count: { _all: true },
  });
  for (const row of rows) if (row.assigneeId) out.set(row.assigneeId, row._count._all);
  return out;
}

// --- owners who may have left -------------------------------------------------

export interface OwnedPlace {
  organizationId: string;
  assigneeId: string;
  departmentId: string | null;
}

/**
 * Each (owner, team) of one organisation where this owner holds open
 * conversations: what the departed-member sweep asks about for one person,
 * once per place rather than once per conversation.
 */
export function findOwnedPlacesOf(organizationId: string, userId: string): Promise<OwnedPlace[]> {
  return prisma.$queryRaw<OwnedPlace[]>`
    SELECT DISTINCT organization_id AS "organizationId", assignee_id AS "assigneeId",
           department_id AS "departmentId"
      FROM helpdesk_conversations
     WHERE is_open AND assignee_id = ${userId}
       AND ${sqlForOrg("own_org", organizationId)}
     ORDER BY 1, 2, 3`;
}

/**
 * Every (organisation, owner, team) that holds open conversations, in every
 * organisation: the nightly sweep's, which asks the same question of everybody.
 */
export function findEveryOwnedPlace(): Promise<OwnedPlace[]> {
  return prisma.$queryRaw<OwnedPlace[]>`
    SELECT DISTINCT organization_id AS "organizationId", assignee_id AS "assigneeId",
           department_id AS "departmentId"
      FROM helpdesk_conversations
     WHERE is_open AND assignee_id IS NOT NULL
     ORDER BY 1, 2, 3`;
}

/** The open conversations one owner holds in one place. */
export async function findOwnedConversationIds(place: OwnedPlace): Promise<string[]> {
  const rows = await prisma.helpdeskConversation.findMany({
    where: {
      ...whereForOrg("own_org", place.organizationId),
      assigneeId: place.assigneeId,
      departmentId: place.departmentId,
      isOpen: true,
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return rows.map((row) => row.id);
}

// --- a department's open work, for the kernel's deactivation ----------------

/** The open conversations routed to the department, under the caller's transaction. */
export async function findOpenInDepartment(
  tx: Tx,
  organizationId: string,
  departmentId: string,
): Promise<string[]> {
  const rows = await tx.helpdeskConversation.findMany({
    where: { ...whereForOrg("own_org", organizationId), departmentId, isOpen: true },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return rows.map((row) => row.id);
}

// --- a team a conversation moves onto ------------------------------------------

/**
 * Whether the organisation's department is active, read `FOR SHARE` in `tx`
 * (#182 C8): a move onto a team waits for a deactivation holding the team's
 * row `FOR UPDATE`, then reads what it committed. False for a department that
 * is not the organisation's.
 */
export async function departmentActiveForMove(
  tx: Tx,
  organizationId: string,
  departmentId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ isActive: boolean }[]>`
    SELECT is_active AS "isActive" FROM departments
     WHERE id = ${departmentId} AND ${sqlForOrg("own_org", organizationId)}
     FOR SHARE`;
  return rows[0]?.isActive ?? false;
}
