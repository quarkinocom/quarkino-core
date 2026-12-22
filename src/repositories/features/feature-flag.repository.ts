import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/** A client or the one of a running transaction. */
type Db = Prisma.TransactionClient | typeof prisma;

/** Persistence for white-label feature flags (M23). One row per feature key. */

export function listFeatureFlags(db: Db = prisma) {
  return db.featureFlag.findMany();
}

/**
 * Run `fn` in a transaction that holds the one lock every change of a flag takes
 * (F-318): the check of a switch (a dependency on, no dependent on) and its write
 * are then one step, and two operators cannot both pass the check on the states
 * each saw. Transaction-scoped, so a commit or a rollback releases it.
 */
export function withFeatureLock<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('features:toggle'))`;
      return fn(tx);
    },
    { timeout: 15_000 },
  );
}

export function findFeatureFlag(key: string) {
  return prisma.featureFlag.findUnique({ where: { key } });
}

/** Set a flag's state, stamping who toggled it (idempotent upsert by key). */
export function upsertFeatureFlag(
  key: string,
  enabled: boolean,
  updatedById: string | null,
  db: Db = prisma,
) {
  return db.featureFlag.upsert({
    where: { key },
    update: { enabled, updatedById },
    create: { key, enabled, updatedById },
  });
}

/** Remove a flag's row, so the feature answers with its default again. Idempotent. */
export function deleteFeatureFlag(key: string, db: Db = prisma) {
  return db.featureFlag.deleteMany({ where: { key } });
}
