import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Persistence for "remember this browser" trusted devices (M20 T20.10). Only a
 * hash of the opaque device token is stored; the raw token lives in an httpOnly
 * cookie. All operations are user-scoped.
 */

export interface CreateTrustedDeviceData {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  label?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export function createTrustedDevice(data: CreateTrustedDeviceData) {
  return prisma.trustedDevice.create({
    data: {
      userId: data.userId,
      tokenHash: data.tokenHash,
      expiresAt: data.expiresAt,
      label: data.label ?? null,
      ipAddress: data.ipAddress ?? null,
      userAgent: data.userAgent ?? null,
    },
  });
}

/** Find a live (non-revoked, unexpired) trusted device by its token hash + owner. */
export function findActiveTrustedDevice(userId: string, tokenHash: string) {
  return prisma.trustedDevice.findFirst({
    where: { userId, tokenHash, revokedAt: null, expiresAt: { gt: new Date() } },
  });
}

export function touchTrustedDevice(id: string) {
  return prisma.trustedDevice.update({ where: { id }, data: { lastUsedAt: new Date() } });
}

export async function listActiveTrustedDevicesForUserPage(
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
    filter?: Prisma.TrustedDeviceWhereInput;
    orderBy?: Prisma.TrustedDeviceOrderByWithRelationInput[];
  },
) {
  // AND, not a spread (#694) — the same collision as the session list beside
  // it: a contract's own `expiresAt` range and the rule that makes this list
  // the devices still trusted are one key, and a merge keeps one of them.
  const where = {
    AND: [filter ?? {}, { userId, revokedAt: null, expiresAt: { gt: new Date() } }],
  };
  const [rows, total] = await prisma.$transaction([
    prisma.trustedDevice.findMany({ where, orderBy: orderBy ?? { createdAt: "desc" }, skip, take }),
    prisma.trustedDevice.count({ where }),
  ]);
  return { rows, total };
}

/** Revoke one of the user's own devices; count 0 ⇒ not theirs (→ 404). */
export function revokeTrustedDeviceForUser(id: string, userId: string) {
  return prisma.trustedDevice.updateMany({
    where: { id, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export function revokeAllTrustedDevicesForUser(userId: string) {
  return prisma.trustedDevice.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
