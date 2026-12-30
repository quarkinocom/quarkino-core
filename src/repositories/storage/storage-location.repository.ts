import { prisma } from "../../database/prisma.js";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { STORAGE_CONFIG_ID } from "./storage-config.repository.js";

/**
 * Panel-configured storage locations (#158, decision A).
 *
 * Every ordinary read selects {@link SAFE}, which leaves the sealed credential
 * out: there is no field to leak. The one read that takes it is
 * {@link findStorageLocationsWithSecrets}, for the runtime that builds clients.
 */
const SAFE = {
  id: true,
  name: true,
  endpoint: true,
  region: true,
  bucket: true,
  forcePathStyle: true,
  publicBaseUrl: true,
  uploadUrl: true,
  isPublicBucket: true,
  credentialsFingerprint: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface SafeStorageLocation {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  publicBaseUrl: string;
  uploadUrl: string | null;
  isPublicBucket: boolean;
  credentialsFingerprint: string;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

export function listStorageLocations(): Promise<SafeStorageLocation[]> {
  return prisma.storageLocation.findMany({ select: SAFE, orderBy: { name: "asc" } });
}

export function findStorageLocation(name: string): Promise<SafeStorageLocation | null> {
  return prisma.storageLocation.findUnique({ where: { name }, select: SAFE });
}

/** The runtime's read: every location with its sealed credential. Nothing else calls it. */
export function findStorageLocationsWithSecrets(
  client: Pick<PrismaClient, "storageLocation"> = prisma,
) {
  return client.storageLocation.findMany({
    select: { ...SAFE, credentialsSealed: true },
    orderBy: { name: "asc" },
  });
}

/** The sealed credential of one location, for a connection test that keeps it. */
export async function findStorageLocationSecret(name: string): Promise<string | null> {
  const row = await prisma.storageLocation.findUnique({
    where: { name },
    select: { credentialsSealed: true },
  });
  return row?.credentialsSealed ?? null;
}

export interface StorageLocationWrite {
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  publicBaseUrl: string;
  uploadUrl: string | null;
  isPublicBucket: boolean;
  credentialsSealed: string;
  credentialsFingerprint: string;
}

export function createStorageLocation(
  name: string,
  data: StorageLocationWrite,
): Promise<SafeStorageLocation> {
  return prisma.storageLocation.create({ data: { name, ...data }, select: SAFE });
}

/**
 * Apply a change and bump the revision, only if nobody changed the row since
 * `revision` was read: two operators editing one location do not silently
 * overwrite each other. Null when the row moved on.
 */
export async function updateStorageLocation(
  name: string,
  revision: number,
  data: Partial<StorageLocationWrite>,
): Promise<SafeStorageLocation | null> {
  const { count } = await prisma.storageLocation.updateMany({
    where: { name, revision },
    data: { ...data, revision: { increment: 1 } },
  });
  return count === 0 ? null : findStorageLocation(name);
}

export async function deleteStorageLocation(name: string): Promise<boolean> {
  const { count } = await prisma.storageLocation.deleteMany({ where: { name } });
  return count > 0;
}

/**
 * Delete a location that kept copies as a mirror, and forget that it did: it
 * leaves the former mirrors, and the removals still owed there are dropped,
 * because nothing will reach that store again. Says how many were owed.
 *
 * `former_mirrors` is changed in place, so a mirror switched off at the same
 * moment is not lost.
 */
export function deleteLocationForgettingCopies(name: string): Promise<{ owedRemovals: number }> {
  return prisma.$transaction(async (tx) => {
    await tx.storageLocation.deleteMany({ where: { name } });
    await tx.$executeRaw`
      UPDATE "storage_config" SET "former_mirrors" = array_remove("former_mirrors", ${name})
      WHERE "id" = ${STORAGE_CONFIG_ID}`;
    const { count } = await tx.storageWrite.deleteMany({
      where: { location: name, leftBehind: false },
    });
    return { owedRemovals: count };
  });
}

/** Set the private location; the row exists once an upgrade has run. */
export function setPrivateLocation(location: string | null) {
  return prisma.storageConfig.update({
    where: { id: STORAGE_CONFIG_ID },
    data: { privateLocation: location },
  });
}

/**
 * How many stored objects each location holds, per kind, by SQL table name.
 *
 * Every table with a `storage_target` column, found in the schema (the same
 * rule the upgrade's stamp uses), except a table whose column is a rule. A
 * null is counted under `null`: it belongs to the environment's base location.
 */
export async function countObjectsByLocation(
  tables: readonly string[],
): Promise<{ table: string; location: string | null; count: number }[]> {
  const out: { table: string; location: string | null; count: number }[] = [];
  for (const table of tables) {
    const rows = await prisma.$queryRawUnsafe<{ location: string | null; count: bigint }[]>(
      `SELECT storage_target AS location, count(*) AS count FROM "${table}" GROUP BY storage_target`,
    );
    for (const row of rows) out.push({ table, location: row.location, count: Number(row.count) });
  }
  return out;
}

/** Whether any stored object's row names this location. */
export async function locationHoldsObjects(
  tables: readonly string[],
  location: string,
): Promise<boolean> {
  for (const table of tables) {
    const rows = await prisma.$queryRawUnsafe<{ one: number }[]>(
      `SELECT 1 AS one FROM "${table}" WHERE storage_target = $1 LIMIT 1`,
      location,
    );
    if (rows.length > 0) return true;
  }
  return false;
}

/** How many upload rules send files to this location; only private ones when asked. */
export function countPoliciesTargeting(name: string, privateOnly = false): Promise<number> {
  return prisma.uploadPolicy.count({
    where: { storageTarget: name, ...(privateOnly ? { isPrivate: true } : {}) },
  });
}

/** The upload rules that send their files to a named location, by key. */
export function listPoliciesWithTarget() {
  return prisma.uploadPolicy.findMany({
    where: { storageTarget: { not: null } },
    orderBy: { key: "asc" },
    select: { id: true, key: true, name: true, storageTarget: true },
  });
}

const TABLE_NAME = /^[a-z][a-z0-9_]*$/;

/** The tables of this schema with a `storage_target` column, by their SQL names. */
export async function tablesRecordingLocation(
  client: Pick<PrismaClient, "$queryRaw"> = prisma,
): Promise<string[]> {
  const rows = await client.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
     WHERE table_schema = current_schema() AND column_name = 'storage_target'
     ORDER BY table_name`;
  // Names come from the catalogue, not from a caller; the check still refuses
  // anything that is not a plain identifier before it reaches the statement.
  return rows.map((row) => row.table_name).filter((name) => TABLE_NAME.test(name));
}
