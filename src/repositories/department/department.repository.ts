import { prisma } from "../../database/prisma.js";
import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import { liveGrantFilter } from "../../services/authz/grant-expiry.js";
import { whereForOrg } from "../../services/authz/scope.js";
import { MEMBERSHIP_CHANGED } from "../../modules/kernel/public/events.js";
import { emit } from "../../services/events/emit.js";

/**
 * An organisation's departments and their members (#181, D-011): the only
 * file that reads or writes the two tables.
 *
 * Every read takes the organisation, and a department is found by id AND
 * organisation, never by id alone: an id from another organisation must be
 * indistinguishable from one that does not exist.
 */

type Client = Pick<PrismaClient, "department" | "departmentMember" | "membership"> & {
  $queryRaw: PrismaClient["$queryRaw"];
};

export const DEPARTMENT_SELECT = {
  id: true,
  key: true,
  name: true,
  description: true,
  isActive: true,
  sortOrder: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type DepartmentRow = Prisma.DepartmentGetPayload<{ select: typeof DEPARTMENT_SELECT }>;

export async function listDepartments(
  organizationId: string,
  args: {
    where: Record<string, unknown>;
    orderBy: Record<string, "asc" | "desc">[];
    skip: number;
    take: number;
  },
) {
  const where: Prisma.DepartmentWhereInput = {
    ...args.where,
    ...whereForOrg("own_org", organizationId),
  };
  const [rows, total] = await Promise.all([
    prisma.department.findMany({
      where,
      select: { ...DEPARTMENT_SELECT, _count: { select: { members: true } } },
      orderBy: args.orderBy,
      skip: args.skip,
      take: args.take,
    }),
    prisma.department.count({ where }),
  ]);
  return { rows, total };
}

export function findDepartment(organizationId: string, id: string, client: Client = prisma) {
  return client.department.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
    select: { ...DEPARTMENT_SELECT, _count: { select: { members: true } } },
  });
}

export function createDepartment(
  data: {
    organizationId: string;
    key: string;
    name: Prisma.InputJsonValue;
    description: Prisma.InputJsonValue | null;
    isActive: boolean;
    sortOrder: number;
  },
  client: Client = prisma,
) {
  return client.department.create({
    data: { ...data, description: data.description ?? Prisma.DbNull },
    select: { ...DEPARTMENT_SELECT, _count: { select: { members: true } } },
  });
}

export function updateDepartment(
  id: string,
  data: {
    key?: string;
    name?: Prisma.InputJsonValue;
    description?: Prisma.InputJsonValue | null;
    isActive?: boolean;
    sortOrder?: number;
  },
  client: Client = prisma,
) {
  const { description, ...rest } = data;
  return client.department.update({
    where: { id },
    data: {
      ...rest,
      ...(description === undefined
        ? {}
        : { description: description === null ? Prisma.DbNull : description }),
    },
    select: { ...DEPARTMENT_SELECT, _count: { select: { members: true } } },
  });
}

/** Run `work` in one transaction: a deactivation, and what it moves (#182 C8). */
export function inDepartmentTransaction<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(work, { maxWait: 10_000, timeout: 30_000 });
}

/**
 * Lock the organisation's department `FOR UPDATE` in `tx` and say whether it is
 * active, or null when it is not the organisation's. A row routed to it
 * meanwhile waits on the lock (its foreign key takes a share of the row), and
 * is written once the transaction commits.
 */
export async function lockDepartment(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  organizationId: string,
  id: string,
  mode: "update" | "share" = "update",
): Promise<{ isActive: boolean } | null> {
  const rows =
    mode === "update"
      ? await tx.$queryRaw<{ isActive: boolean }[]>`
          SELECT is_active AS "isActive" FROM departments
           WHERE id = ${id} AND organization_id = ${organizationId} FOR UPDATE`
      : await tx.$queryRaw<{ isActive: boolean }[]>`
          SELECT is_active AS "isActive" FROM departments
           WHERE id = ${id} AND organization_id = ${organizationId} FOR SHARE`;
  return rows[0] ?? null;
}

/**
 * Delete the department unless a row still refers to it, in one transaction.
 *
 * `references` is how many rows still point at it (nothing was deleted);
 * `deleted` is false when the row was already gone, so the loser of two
 * concurrent deletes answers 404 rather than 500.
 */
export function deleteUnreferencedDepartment(
  organizationId: string,
  id: string,
): Promise<{ deleted: boolean; references: number }> {
  return prisma.$transaction(async (tx) => {
    // Lock the row first, so a reference written between the count and the
    // delete waits for this transaction and then fails on the missing parent.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM departments WHERE id = ${id} AND organization_id = ${organizationId} FOR UPDATE`;
    if (locked.length === 0) return { deleted: false, references: 0 };
    const references = await countDepartmentReferences(id, tx);
    if (references > 0) return { deleted: false, references };
    const { count } = await tx.department.deleteMany({
      where: { id, ...whereForOrg("own_org", organizationId) },
    });
    return { deleted: count > 0, references: 0 };
  });
}

/**
 * How many rows of any table still point at this department.
 *
 * Read off the database's own foreign keys rather than a list kept in code, so
 * a module that adds a reference later (the helpdesk's conversations) is
 * counted without the kernel knowing it exists. Only keys that would refuse the
 * delete are counted: a cascading or nulling key is not "still used". A key of
 * two columns (D-004 rule 7: `(organization_id, department_id)`) is read by its
 * column that names the department's `id`.
 */
export async function countDepartmentReferences(id: string, client: Client = prisma) {
  const keys = await client.$queryRaw<{ table: string; column: string }[]>`
    SELECT c.conrelid::regclass::text AS "table", a.attname AS "column"
    FROM pg_constraint c
    CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(local_col, target_col)
    JOIN pg_attribute t ON t.attrelid = c.confrelid AND t.attnum = k.target_col
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.local_col
    WHERE c.contype = 'f'
      AND c.confrelid = 'departments'::regclass
      AND t.attname = 'id'
      AND c.confdeltype IN ('r', 'a')`;
  let total = 0;
  for (const key of keys) {
    const rows = await client.$queryRaw<{ n: bigint }[]>`
      SELECT count(*)::bigint AS n FROM ${Prisma.raw(quoteTable(key.table))}
      WHERE ${Prisma.raw(`"${key.column.replace(/"/g, '""')}"`)} = ${id}`;
    total += Number(rows[0]?.n ?? 0);
  }
  return total;
}

/** `regclass::text` is already quoted where it needs to be; refuse anything else. */
function quoteTable(name: string): string {
  if (!/^("?[A-Za-z_][A-Za-z0-9_]*"?\.)?"?[A-Za-z_][A-Za-z0-9_]*"?$/.test(name)) {
    throw new Error(`Unexpected table name from pg_constraint: ${name}`);
  }
  return name;
}

// --- members ----------------------------------------------------------------

const MEMBER_SELECT = {
  userId: true,
  isLead: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { email: true, firstName: true, lastName: true } },
} as const;

export type DepartmentMemberRow = Prisma.DepartmentMemberGetPayload<{
  select: typeof MEMBER_SELECT;
}>;

export async function listDepartmentMembers(
  departmentId: string,
  args: { skip: number; take: number },
) {
  const where = { departmentId };
  const [rows, total] = await Promise.all([
    prisma.departmentMember.findMany({
      where,
      select: MEMBER_SELECT,
      orderBy: [{ isLead: "desc" }, { createdAt: "asc" }, { userId: "asc" }],
      skip: args.skip,
      take: args.take,
    }),
    prisma.departmentMember.count({ where }),
  ]);
  return { rows, total };
}

export function findDepartmentMember(
  departmentId: string,
  userId: string,
  client: Client = prisma,
) {
  return client.departmentMember.findUnique({
    where: { departmentId_userId: { departmentId, userId } },
    select: MEMBER_SELECT,
  });
}

export function createDepartmentMember(
  data: { departmentId: string; userId: string; isLead: boolean },
  client: Client = prisma,
) {
  return client.departmentMember.create({ data, select: MEMBER_SELECT });
}

export function updateDepartmentMember(
  departmentId: string,
  userId: string,
  data: { isLead: boolean },
  client: Client = prisma,
) {
  return client.departmentMember.update({
    where: { departmentId_userId: { departmentId, userId } },
    data,
    select: MEMBER_SELECT,
  });
}

/**
 * Take a person off a team, and state it (`kernel.membership.changed`, #182
 * C8) in the same transaction: the event exists exactly when the row is gone.
 */
export function removeDepartmentMember(
  organizationId: string,
  departmentId: string,
  userId: string,
): Promise<{ count: number }> {
  return prisma.$transaction(async (tx) => {
    const removed = await tx.departmentMember.deleteMany({ where: { departmentId, userId } });
    if (removed.count > 0) await emit(tx, MEMBERSHIP_CHANGED, { organizationId, userId });
    return removed;
  });
}

/** Every department membership a person holds in one organisation, removed. */
export function deleteDepartmentMembershipsIn(
  organizationId: string,
  userId: string,
  client: Pick<PrismaClient, "departmentMember"> = prisma,
) {
  return client.departmentMember.deleteMany({ where: { userId, department: { organizationId } } });
}

/** The person's membership of the organisation, with what decides whether it is in force. */
export function findOrganizationMembership(
  organizationId: string,
  userId: string,
  client: Client = prisma,
) {
  return client.membership.findFirst({
    where: { userId, ...whereForOrg("own_org", organizationId) },
    select: {
      status: true,
      expiresAt: true,
      organization: { select: { status: true } },
    },
  });
}

/** The memberships of these people in one organisation, for a page of members. */
export function findOrganizationMemberships(organizationId: string, userIds: readonly string[]) {
  return prisma.membership.findMany({
    where: { userId: { in: [...userIds] }, ...whereForOrg("own_org", organizationId) },
    select: {
      userId: true,
      status: true,
      expiresAt: true,
      organization: { select: { status: true } },
    },
  });
}

/**
 * The departments of this organisation a person is a member of, while their
 * membership of it is in force.
 *
 * One query, read every time: the membership's status, its expiry and the
 * organisation's own status are applied here, in the same terms as
 * `effectiveStatus`, so a suspension takes effect on the next read with no
 * cache to bust. Inactive departments are left out unless asked for.
 */
export async function findDepartmentIdsOf(
  userId: string,
  organizationId: string,
  options: { includeInactive?: boolean; leadOnly?: boolean },
  now: Date = new Date(),
): Promise<string[]> {
  const rows = await prisma.departmentMember.findMany({
    where: {
      userId,
      ...(options.leadOnly ? { isLead: true } : {}),
      department: {
        ...whereForOrg("own_org", organizationId),
        ...(options.includeInactive ? {} : { isActive: true }),
        organization: {
          status: "ACTIVE",
          memberships: {
            some: {
              userId,
              status: "ACTIVE",
              ...liveGrantFilter(now),
            },
          },
        },
      },
    },
    select: { departmentId: true },
  });
  return rows.map((row) => row.departmentId);
}
