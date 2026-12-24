import type { Prisma } from "../../generated/prisma/client.js";
import { isUniqueViolationOn } from "../../database/unique-violation.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { departmentListContract } from "../../models/department/department.schemas.js";
import { effectiveStatus, type EffectiveStatus } from "../organization/membership.service.js";
import { moveOpenWork, openWorkIn } from "./department-work.js";
import {
  createDepartment as insertDepartment,
  createDepartmentMember,
  deleteUnreferencedDepartment,
  removeDepartmentMember,
  findDepartment,
  findDepartmentIdsOf,
  findDepartmentMember,
  findOrganizationMembership,
  findOrganizationMemberships,
  inDepartmentTransaction,
  lockDepartment,
  listDepartmentMembers,
  listDepartments as readDepartments,
  updateDepartment as writeDepartment,
  updateDepartmentMember,
  type DepartmentMemberRow,
  type DepartmentRow,
} from "../../repositories/department/department.repository.js";

/**
 * Departments: the teams of an organisation (#181, D-011 §2).
 *
 * ## A scope, not a role
 *
 * A role is instance-wide vocabulary and a membership holds one, so a team
 * cannot be a role. A department is where a role's verbs apply: the
 * helpdesk's `helpdesk:work` reaches the conversations of the departments a
 * person is in. Everything here acts in ONE organisation, the caller's acting
 * one, and a department of another organisation is a 404.
 *
 * ## Inert, not deleted
 *
 * A person must hold an ACTIVE membership of the organisation to be added. A
 * membership that is later suspended or expires, or an organisation put on
 * hold, leaves the department row in place and makes it inert:
 * {@link departmentsOf} leaves it out, and the member list says so. Lifting the
 * suspension restores it, which is the direction the membership rules already
 * take. Removing the person from the organisation removes their rows there.
 */

export type LocaleMap = Record<string, string>;

export interface DepartmentView {
  id: string;
  key: string;
  name: LocaleMap;
  description: LocaleMap | null;
  isActive: boolean;
  sortOrder: number;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DepartmentMemberView {
  userId: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  isLead: boolean;
  /** The person's membership of the organisation, as it stands now. */
  membershipStatus: EffectiveStatus | "NONE";
  /** Whether this row counts: false while the membership is not ACTIVE. */
  inForce: boolean;
  createdAt: string;
  updatedAt: string;
}

const notFound = () => new NotFoundError({ messageKey: "department.not_found" });
const memberNotFound = () => new NotFoundError({ messageKey: "department.member_not_found" });

function asLocaleMap(value: Prisma.JsonValue | null): LocaleMap | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const out: LocaleMap = {};
  for (const [locale, text] of Object.entries(value)) {
    if (typeof text === "string") out[locale] = text;
  }
  return out;
}

function toView(row: DepartmentRow & { _count: { members: number } }): DepartmentView {
  return {
    id: row.id,
    key: row.key,
    name: asLocaleMap(row.name) ?? {},
    description: asLocaleMap(row.description),
    isActive: row.isActive,
    sortOrder: row.sortOrder,
    memberCount: row._count.members,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

type MembershipFacts = {
  status: Parameters<typeof effectiveStatus>[0];
  expiresAt: Date | null;
  organization: { status: Parameters<typeof effectiveStatus>[1] };
} | null;

function statusOf(membership: MembershipFacts): EffectiveStatus | "NONE" {
  if (!membership) return "NONE";
  return effectiveStatus(membership.status, membership.organization.status, membership.expiresAt);
}

function memberView(row: DepartmentMemberRow, membership: MembershipFacts): DepartmentMemberView {
  const status = statusOf(membership);
  return {
    userId: row.userId,
    email: row.user.email,
    firstName: row.user.firstName,
    lastName: row.user.lastName,
    isLead: row.isLead,
    membershipStatus: status,
    inForce: status === "ACTIVE",
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function keyTaken(error: unknown, key: string): never | void {
  if (
    isUniqueViolationOn(error, "departments_organization_id_key_key") ||
    isUniqueViolationOn(error, "key")
  ) {
    throw new ConflictError({ messageKey: "department.key_taken", params: { key } });
  }
}

async function requireDepartment(organizationId: string, id: string) {
  const row = await findDepartment(organizationId, id);
  if (!row) throw notFound();
  return row;
}

// --- departments --------------------------------------------------------------

export async function listDepartments(organizationId: string, query: ListQueryInput) {
  const { isActive, ...rest } = query;
  const { where, orderBy, page } = departmentListContract.resolve(rest);
  const { rows, total } = await readDepartments(organizationId, {
    where: { ...where, ...(typeof isActive === "boolean" ? { isActive } : {}) },
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { departments: rows.map(toView), ...pageMeta(total, page) };
}

export async function getDepartment(organizationId: string, id: string) {
  return { department: toView(await requireDepartment(organizationId, id)) };
}

export interface CreateDepartmentInput {
  key: string;
  name: LocaleMap;
  description?: LocaleMap | null;
  isActive?: boolean;
  sortOrder?: number;
}

export async function createDepartment(organizationId: string, input: CreateDepartmentInput) {
  try {
    const row = await insertDepartment({
      organizationId,
      key: input.key,
      name: input.name,
      description: input.description ?? null,
      isActive: input.isActive ?? true,
      sortOrder: input.sortOrder ?? 0,
    });
    return { department: toView(row) };
  } catch (error) {
    keyTaken(error, input.key);
    throw error;
  }
}

export type UpdateDepartmentInput = Partial<CreateDepartmentInput> & {
  /**
   * With `isActive: false`: the department of the same organisation its open
   * work moves to (#182 C8). Read only by a deactivation.
   */
  reassignTo?: string;
};

const reassignInvalid = () =>
  new ValidationError(
    { reassignTo: "department.reassign_target_invalid" },
    { messageKey: "department.reassign_target_invalid" },
  );

/**
 * Change a department.
 *
 * **Deactivating one that still holds open work** (a helpdesk conversation
 * routed to it, #182 C8) is refused, 409 `department.has_open_work` naming how
 * many, unless the same request names `reassignTo`: another active department
 * of the organisation, to which that work is then moved, in the same
 * transaction, by the module that holds it. Refused before, a deactivated team
 * would hold conversations nobody on it is shown any more (its members' scope
 * leaves inactive teams out). The department's row is locked for the length of
 * it: work routed to it before is counted; a move onto it during waits and is
 * then refused by the module that makes it (`kernel.departments.work`).
 *
 * `reassignTo` without a deactivation, naming this same department, or one that
 * is not the organisation's active department is 422
 * `department.reassign_target_invalid`.
 */
export async function updateDepartment(
  organizationId: string,
  id: string,
  input: UpdateDepartmentInput,
) {
  const { reassignTo, ...fields } = input;
  const before = await requireDepartment(organizationId, id);
  const deactivating = fields.isActive === false && before.isActive;
  if (reassignTo !== undefined && (!deactivating || reassignTo === id)) throw reassignInvalid();
  const data = {
    ...(fields.key !== undefined ? { key: fields.key } : {}),
    ...(fields.name !== undefined ? { name: fields.name } : {}),
    ...(fields.description !== undefined ? { description: fields.description } : {}),
    ...(fields.isActive !== undefined ? { isActive: fields.isActive } : {}),
    ...(fields.sortOrder !== undefined ? { sortOrder: fields.sortOrder } : {}),
  };
  try {
    if (!deactivating) {
      const row = await writeDepartment(id, data);
      return { before: toView(before), department: toView(row), reassigned: null };
    }
    const outcome = await inDepartmentTransaction(async (tx) => {
      if (!(await lockDepartment(tx, organizationId, id))) throw notFound();
      if (reassignTo !== undefined) {
        const target = await lockDepartment(tx, organizationId, reassignTo, "share");
        if (!target?.isActive) throw reassignInvalid();
      }
      const open = await openWorkIn(tx, organizationId, id);
      if (open > 0 && reassignTo === undefined) {
        throw new ConflictError({
          messageKey: "department.has_open_work",
          params: { count: open },
        });
      }
      const move =
        reassignTo !== undefined && open > 0
          ? await moveOpenWork(tx, organizationId, id, reassignTo)
          : null;
      const row = await writeDepartment(id, data, tx);
      return { row, move };
    });
    await outcome.move?.settle();
    return {
      before: toView(before),
      department: toView(outcome.row),
      reassigned:
        reassignTo !== undefined ? { to: reassignTo, moved: outcome.move?.moved ?? 0 } : null,
    };
  } catch (error) {
    if (fields.key !== undefined) keyTaken(error, fields.key);
    throw error;
  }
}

/**
 * Delete a department nothing refers to.
 *
 * Refused while a record still points at it (409 `department.in_use`, naming
 * how many), on the media precedent: deleting what a conversation was routed
 * to would either take the conversation with it or leave it pointing at
 * nothing. The way out is to move those records, or to deactivate.
 */
export async function deleteDepartment(organizationId: string, id: string) {
  const row = await requireDepartment(organizationId, id);
  const { deleted, references } = await deleteUnreferencedDepartment(organizationId, id);
  if (references > 0) {
    throw new ConflictError({ messageKey: "department.in_use", params: { count: references } });
  }
  if (!deleted) throw notFound();
  return { department: toView(row) };
}

// --- members ------------------------------------------------------------------

export async function listMembers(organizationId: string, id: string, query: PageRequest) {
  await requireDepartment(organizationId, id);
  const page = resolvePage(query);
  const { rows, total } = await listDepartmentMembers(id, { skip: page.skip, take: page.take });
  const memberships = new Map(
    (
      await findOrganizationMemberships(
        organizationId,
        rows.map((row) => row.userId),
      )
    ).map((m) => [m.userId, m]),
  );
  return {
    members: rows.map((row) => memberView(row, memberships.get(row.userId) ?? null)),
    ...pageMeta(total, page),
  };
}

export async function addMember(
  organizationId: string,
  id: string,
  input: { userId: string; isLead?: boolean },
) {
  await requireDepartment(organizationId, id);
  const membership = await findOrganizationMembership(organizationId, input.userId);
  if (statusOf(membership) !== "ACTIVE") {
    throw new ValidationError(
      { userId: "department.member_not_in_organization" },
      { messageKey: "department.member_not_in_organization" },
    );
  }
  try {
    const row = await createDepartmentMember({
      departmentId: id,
      userId: input.userId,
      isLead: input.isLead ?? false,
    });
    return { member: memberView(row, membership) };
  } catch (error) {
    if (
      isUniqueViolationOn(error, "department_members_pkey") ||
      isUniqueViolationOn(error, "user_id")
    ) {
      throw new ConflictError({ messageKey: "department.already_a_member" });
    }
    throw error;
  }
}

export async function updateMember(
  organizationId: string,
  id: string,
  userId: string,
  input: { isLead: boolean },
) {
  await requireDepartment(organizationId, id);
  const before = await findDepartmentMember(id, userId);
  if (!before) throw memberNotFound();
  const row = await updateDepartmentMember(id, userId, { isLead: input.isLead });
  const membership = await findOrganizationMembership(organizationId, userId);
  return { before: before.isLead, member: memberView(row, membership) };
}

export async function removeMember(organizationId: string, id: string, userId: string) {
  await requireDepartment(organizationId, id);
  const { count } = await removeDepartmentMember(organizationId, id, userId);
  if (count === 0) throw memberNotFound();
}

// --- what other code asks -----------------------------------------------------

/**
 * The departments of `organizationId` this person is on, while their
 * membership of it is in force. What every reach decision reads (the
 * helpdesk's operator scope); never cached with a session.
 */
export function departmentsOf(
  userId: string,
  organizationId: string,
  options: { includeInactive?: boolean; leadOnly?: boolean } = {},
): Promise<string[]> {
  return findDepartmentIdsOf(userId, organizationId, options);
}
