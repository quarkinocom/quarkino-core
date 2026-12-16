import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Returns the address to prefill at checkout: the user's default if one is
 * flagged, otherwise their most recently updated address. Null when the user
 * has no saved addresses yet.
 */
export function findDefaultAddressForUser(userId: string) {
  return prisma.address.findFirst({
    where: { userId },
    orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }],
  });
}

export async function findAddressesForUserPage(
  userId: string,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.AddressWhereInput;
    orderBy?: Prisma.AddressOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), userId };
  const [rows, total] = await prisma.$transaction([
    prisma.address.findMany({
      where,
      orderBy: orderBy ?? [{ isDefault: "desc" }, { updatedAt: "desc" }],
      skip,
      take,
    }),
    prisma.address.count({ where }),
  ]);
  return { rows, total };
}

/** Scoped lookup — the userId guard is the ownership/authorization check. */
export function findAddressForUser(id: string, userId: string) {
  return prisma.address.findFirst({ where: { id, userId } });
}

export function countAddressesForUser(userId: string) {
  return prisma.address.count({ where: { userId } });
}

export interface AddressCreateData {
  label?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  company?: string | null;
  address1: string;
  address2?: string | null;
  city: string;
  province?: string | null;
  zip: string;
  countryCode: string;
  phone?: string | null;
  userPhoneId?: string | null;
  divisionId?: string | null;
}

export type AddressUpdateData = Partial<AddressCreateData>;

/**
 * Creates an address. When it should become the default, the previous default
 * is cleared first in the same transaction, preserving the "at most one
 * default" invariant.
 */
export function createAddress(userId: string, data: AddressCreateData, makeDefault: boolean) {
  return prisma.$transaction(async (tx) => {
    if (makeDefault) {
      await tx.address.updateMany({
        where: { userId, isDefault: true },
        data: { isDefault: false },
      });
    }
    return tx.address.create({ data: { userId, ...data, isDefault: makeDefault } });
  });
}

/** Ownership must be verified by the caller (findAddressForUser) before this runs. */
export function updateAddress(
  id: string,
  userId: string,
  data: AddressUpdateData,
  makeDefault: boolean | undefined,
) {
  return prisma.$transaction(async (tx) => {
    if (makeDefault) {
      await tx.address.updateMany({
        where: { userId, isDefault: true, NOT: { id } },
        data: { isDefault: false },
      });
    }
    return tx.address.update({
      where: { id },
      data: { ...data, ...(makeDefault !== undefined ? { isDefault: makeDefault } : {}) },
    });
  });
}

export function setDefaultAddress(id: string, userId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.address.updateMany({
      where: { userId, isDefault: true, NOT: { id } },
      data: { isDefault: false },
    });
    return tx.address.update({ where: { id }, data: { isDefault: true } });
  });
}

export function deleteAddress(id: string) {
  return prisma.address.delete({ where: { id } });
}

/** Promotes the most-recently-updated address to default (used after deleting the default). */
export function promoteLatestAddressToDefault(userId: string) {
  return prisma.$transaction(async (tx) => {
    const latest = await tx.address.findFirst({
      where: { userId },
      orderBy: { updatedAt: "desc" },
    });
    if (latest) {
      await tx.address.update({ where: { id: latest.id }, data: { isDefault: true } });
    }
    return latest;
  });
}
