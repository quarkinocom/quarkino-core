import { prisma } from "../../database/prisma.js";
import type { PrismaClient } from "../../generated/prisma/client.js";

/** The one row's id: the instance has one storage state (#158). */
export const STORAGE_CONFIG_ID = "instance";

/** The stored storage state, or null before the first upgrade wrote it. */
export function findStorageConfig(client: Pick<PrismaClient, "storageConfig"> = prisma) {
  return client.storageConfig.findUnique({ where: { id: STORAGE_CONFIG_ID } });
}

/**
 * Write the active location only if nothing is stored yet.
 *
 * Generate-if-absent, never overwrite: the environment SEEDS the active
 * location and then has no say, so a second run with a different
 * `MEDIA_STORAGE_MODE` must not move it (ADR D-010).
 */
export async function seedStorageConfig(
  activeLocation: string,
  client: Pick<PrismaClient, "storageConfig"> = prisma,
) {
  return client.storageConfig.upsert({
    where: { id: STORAGE_CONFIG_ID },
    update: {},
    create: { id: STORAGE_CONFIG_ID, activeLocation },
  });
}
