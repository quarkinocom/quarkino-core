import { prisma } from "../../database/prisma.js";

/**
 * The stored SVGs of the whole instance, for the operator's command that
 * cleans them again. Never narrowed to an organisation: it is the instance's
 * own maintenance, run by whoever holds its shell.
 */
export function listStoredSvgs(after: string | undefined, take: number) {
  return prisma.asset.findMany({
    where: { kind: "SVG", ...(after ? { id: { gt: after } } : {}) },
    select: { id: true, storageKey: true, storageTarget: true },
    orderBy: { id: "asc" },
    take,
  });
}

/** Every asset over one stored object: the bytes are shared, so what is said of them is. */
export function updateAssetsAtKey(
  object: { storageKey: string; storageTarget: string | null },
  data: { sizeBytes: number; checksum?: string },
) {
  return prisma.asset.updateMany({
    where: { storageKey: object.storageKey, storageTarget: object.storageTarget },
    data,
  });
}

export function countStorageMigrationsInFlight(): Promise<number> {
  return prisma.storageMigration.count({
    where: { status: { in: ["QUEUED", "RUNNING"] }, dryRun: false },
  });
}
