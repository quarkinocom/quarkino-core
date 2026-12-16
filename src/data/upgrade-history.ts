import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { parseRelease } from "../version.js";

/**
 * The upgrade history (M74 T74.8): a row per `quarkino upgrade`, written by
 * the run that holds the upgrade lock, so two rows are never written at once.
 *
 * A database migrated from before this table (an upgrade whose own
 * migrations create it) has no history to read and nowhere to write its
 * `RUNNING` row until they apply; every reader here says so with a null
 * rather than failing.
 */

export type UpgradeRow = Prisma.InstanceUpgradeGetPayload<object>;

/** Whether the table exists yet: false until the migration that creates it applies. */
export async function hasUpgradeHistory(client: Pick<PrismaClient, "$queryRaw">): Promise<boolean> {
  const [row] = await client.$queryRaw<
    { found: boolean }[]
  >`SELECT to_regclass('instance_upgrades') IS NOT NULL AS found`;
  return row?.found === true;
}

/** Runs left `RUNNING` by a process that died holding the lock: now `INTERRUPTED`. Their number. */
export async function interruptDeadRuns(client: PrismaClient): Promise<number> {
  const { count } = await client.instanceUpgrade.updateMany({
    where: { status: "RUNNING" },
    data: { status: "INTERRUPTED", finishedAt: new Date() },
  });
  return count;
}

export async function startUpgrade(
  client: PrismaClient,
  run: { fromVersion: string | null; toVersion: string; startedAt: Date },
): Promise<UpgradeRow> {
  return client.instanceUpgrade.create({ data: run });
}

export async function completeUpgrade(
  client: PrismaClient,
  id: string,
  outcome: { migrationsApplied: string[]; sync: Record<string, number> },
): Promise<UpgradeRow> {
  return client.instanceUpgrade.update({
    where: { id },
    data: { status: "COMPLETED", finishedAt: new Date(), ...outcome },
  });
}

export async function failUpgrade(
  client: PrismaClient,
  id: string,
  outcome: {
    phase: string;
    migration?: string | null;
    error: string;
    migrationsApplied: string[];
  },
): Promise<UpgradeRow> {
  return client.instanceUpgrade.update({
    where: { id },
    data: {
      status: "FAILED",
      finishedAt: new Date(),
      failedPhase: outcome.phase,
      failedMigration: outcome.migration ?? null,
      error: outcome.error,
      migrationsApplied: outcome.migrationsApplied,
    },
  });
}

export async function recordNotification(
  client: PrismaClient,
  id: string,
  notification: string,
): Promise<void> {
  await client.instanceUpgrade.update({ where: { id }, data: { notification } });
}

/** The newest run, whatever its end; null with no history. */
export async function latestUpgrade(client: PrismaClient): Promise<UpgradeRow | null> {
  if (!(await hasUpgradeHistory(client))) return null;
  return client.instanceUpgrade.findFirst({ orderBy: { startedAt: "desc" } });
}

/**
 * The version the instance runs (D-005 §7): the newest completed upgrade to a
 * release, else what it was installed at. A development build's upgrade is
 * skipped: it has no place in the release order. Null when nothing is recorded.
 */
export async function installedVersion(client: PrismaClient): Promise<string | null> {
  if (await hasUpgradeHistory(client)) {
    const completed = await client.instanceUpgrade.findMany({
      where: { status: "COMPLETED" },
      orderBy: { finishedAt: "desc" },
      select: { toVersion: true },
    });
    const release = completed.find((row) => parseRelease(row.toVersion));
    if (release) return release.toVersion;
  }
  const install = await client.instanceBootstrap.findFirst({ select: { version: true } });
  return install?.version ?? null;
}
