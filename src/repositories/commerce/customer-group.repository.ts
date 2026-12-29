import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { PriceDisplayMode } from "../../generated/prisma/enums.js";

/** Persistence for customer groups, memberships and price lists (M29 T29.10). */

export interface CustomerGroupWrite {
  key?: string;
  name?: string;
  isDefault?: boolean;
  taxExempt?: boolean;
  priceDisplayMode?: PriceDisplayMode;
  sortOrder?: number;
}

const groupOrder = [{ sortOrder: "desc" as const }, { key: "asc" as const }];

/** The paginated read behind `GET /admin/commerce/groups` (#531). */
export async function listCustomerGroupsPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.CustomerGroupWhereInput;
  orderBy?: Prisma.CustomerGroupOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.customerGroup.findMany({ where, orderBy: orderBy ?? groupOrder, skip, take }),
    prisma.customerGroup.count({ where }),
  ]);
  return { rows, total };
}

export function findCustomerGroupById(id: string) {
  return prisma.customerGroup.findUnique({ where: { id } });
}

export function findCustomerGroupByKey(key: string) {
  return prisma.customerGroup.findUnique({ where: { key } });
}

export function findDefaultCustomerGroup() {
  return prisma.customerGroup.findFirst({ where: { isDefault: true }, orderBy: groupOrder });
}

/**
 * Create a group, keeping "exactly one default" true in one transaction. A plain
 * create (F-463): a key that exists is the unique index's refusal, which the caller
 * answers as a 409; it never overwrites the row that won.
 */
export function createCustomerGroup(data: CustomerGroupWrite & { key: string; name: string }) {
  return prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.customerGroup.updateMany({
        where: { isDefault: true },
        data: { isDefault: false },
      });
    }
    return tx.customerGroup.create({ data });
  });
}

export function updateCustomerGroup(id: string, data: CustomerGroupWrite) {
  return prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.customerGroup.updateMany({
        where: { isDefault: true, id: { not: id } },
        data: { isDefault: false },
      });
    }
    return tx.customerGroup.update({ where: { id }, data });
  });
}

export function deleteCustomerGroup(id: string) {
  return prisma.customerGroup.delete({ where: { id } });
}

/** What still points at a group — the delete guard's input. */
export async function countCustomerGroupReferences(groupId: string) {
  const [members, priceLists, plans] = await Promise.all([
    prisma.userCustomerGroup.count({ where: { groupId } }),
    prisma.priceList.count({ where: { groupId } }),
    prisma.membershipPlan.count({ where: { customerGroupId: groupId } }),
  ]);
  return { members, priceLists, plans };
}

/** The groups a user belongs to, strongest first. */
export function findGroupsForUser(userId: string) {
  return prisma.userCustomerGroup.findMany({
    where: { userId },
    include: { group: true },
    orderBy: [{ group: { sortOrder: "desc" } }, { group: { key: "asc" } }],
  });
}

/**
 * An operator puts somebody in a group by hand (F-461). A person a membership put
 * there is now held by both: the row becomes the operator's own, so the membership's
 * end does not take them out.
 */
export function addUserToGroup(userId: string, groupId: string) {
  return prisma.userCustomerGroup.upsert({
    where: { userId_groupId: { userId, groupId } },
    create: { userId, groupId, source: "MANUAL" },
    update: { source: "MANUAL" },
  });
}

/** Does an active membership of this person give the group? */
export async function membershipGivesGroup(
  client: Prisma.TransactionClient | typeof prisma,
  userId: string,
  groupId: string,
): Promise<boolean> {
  const held = await client.subscription.count({
    where: { userId, status: "ACTIVE", plan: { customerGroupId: groupId } },
  });
  return held > 0;
}

/**
 * An operator takes somebody out of a group by hand (F-462). What the operator put
 * there goes; what an active membership gives stays: the row is kept as the
 * membership's own and leaves with it.
 */
export function removeUserFromGroup(userId: string, groupId: string) {
  return prisma.$transaction(async (tx) => {
    if (await membershipGivesGroup(tx, userId, groupId)) {
      return tx.userCustomerGroup.updateMany({
        where: { userId, groupId },
        data: { source: "MEMBERSHIP" },
      });
    }
    return tx.userCustomerGroup.deleteMany({ where: { userId, groupId } });
  });
}

function priceListWhere(filter: { groupId?: string; currencyCode?: string }) {
  return {
    ...(filter.groupId ? { groupId: filter.groupId } : {}),
    ...(filter.currencyCode ? { currencyCode: filter.currencyCode } : {}),
  };
}

const priceListOrder = [{ priority: "desc" as const }, { createdAt: "desc" as const }];

/** The paginated read behind `GET /admin/commerce/price-lists` (#531). */
export async function listPriceListsPage(
  filter: { groupId?: string; currencyCode?: string },
  {
    skip,
    take,
    listFilter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    listFilter?: Prisma.PriceListWhereInput;
    orderBy?: Prisma.PriceListOrderByWithRelationInput[];
  },
) {
  const where = { ...(listFilter ?? {}), ...priceListWhere(filter) };
  const [rows, total] = await prisma.$transaction([
    prisma.priceList.findMany({ where, orderBy: orderBy ?? priceListOrder, skip, take }),
    prisma.priceList.count({ where }),
  ]);
  return { rows, total };
}

export function findPriceListById(id: string) {
  return prisma.priceList.findUnique({ where: { id } });
}

export function findPriceListByKey(key: string) {
  return prisma.priceList.findUnique({ where: { key } });
}

export interface PriceListWrite {
  key?: string;
  name?: string;
  currencyCode?: string;
  groupId?: string | null;
  validFrom?: Date | null;
  validTo?: Date | null;
  priority?: number;
  isActive?: boolean;
}

export function createPriceList(
  data: PriceListWrite & { key: string; name: string; currencyCode: string },
) {
  return prisma.priceList.create({ data });
}

export function updatePriceList(id: string, data: PriceListWrite) {
  return prisma.priceList.update({ where: { id }, data });
}

/** How many prices a list holds: the rows its delete takes with it (F-150). */
export function countPriceListPrices(priceListId: string) {
  return prisma.entryPrice.count({ where: { priceListId } });
}

export function deletePriceList(id: string) {
  return prisma.priceList.delete({ where: { id } });
}

/**
 * The lists that could apply to a (group, currency) right now: active, in
 * window, and either scoped to this group or to everybody. Ordered so the
 * caller can take the first — highest priority, then the newest, then the id.
 */
export function findApplicablePriceLists(groupId: string | null, currencyCode: string, at: Date) {
  return prisma.priceList.findMany({
    where: {
      currencyCode,
      isActive: true,
      OR: [{ groupId: null }, ...(groupId ? [{ groupId }] : [])],
      AND: [
        { OR: [{ validFrom: null }, { validFrom: { lte: at } }] },
        { OR: [{ validTo: null }, { validTo: { gt: at } }] },
      ],
    },
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }, { id: "asc" }],
    // Which lists, in which order, is all a price asks of them (#334).
    select: { id: true },
  });
}

/** What these price lists are called. They are the instance's own, so no reader is narrowed. */
export async function priceListNames(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.priceList.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true },
  });
  return new Map(rows.map((row) => [row.id, row.name]));
}
