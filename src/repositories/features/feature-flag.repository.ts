import { prisma } from "../../database/prisma.js";

/** Persistence for white-label feature flags (M23). One row per feature key. */

export function listFeatureFlags() {
  return prisma.featureFlag.findMany();
}

export function findFeatureFlag(key: string) {
  return prisma.featureFlag.findUnique({ where: { key } });
}

/** Set a flag's state, stamping who toggled it (idempotent upsert by key). */
export function upsertFeatureFlag(key: string, enabled: boolean, updatedById: string | null) {
  return prisma.featureFlag.upsert({
    where: { key },
    update: { enabled, updatedById },
    create: { key, enabled, updatedById },
  });
}

/** Remove a flag's row, so the feature answers with its default again. Idempotent. */
export function deleteFeatureFlag(key: string) {
  return prisma.featureFlag.deleteMany({ where: { key } });
}
