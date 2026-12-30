import type {
  Prisma,
  StorageMigration,
  StorageMigrationItemStatus,
} from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { STORAGE_CONFIG_ID } from "./storage-config.repository.js";
import { cursorOrderBy, cursorWhere, type CursorPosition } from "../../utils/cursor.js";

/**
 * The migration's reads and writes (#158 C): its own two tables through the
 * client, and the tables that record a location through SQL, because which
 * tables those are is read from the schema and some belong to modules the
 * kernel does not import.
 */

/**
 * Where each table that records a location keeps its object keys, and when its
 * row is private (a SQL expression over the alias `t`).
 *
 * Every table with a `storage_target` column must be here (a contract test
 * holds the two lists together): a table the migration does not know is a
 * table whose objects it would leave behind while moving its rows. A table
 * missing from here makes a migration refuse to start rather than do that.
 */
export interface StoredObjectTable {
  /** Columns holding one object key each (null when the row has none yet). */
  keyColumns: readonly string[];
  /** Whether a `variants` JSON of `{ name: { key } }` holds more keys. */
  variants: boolean;
  /** True for a row whose objects must never be in a public location. */
  isPrivate: string;
  /** When set, only rows for which this is true are moved (the others stay where they are). */
  movable?: string;
}

export const STORED_OBJECT_TABLES: Readonly<Record<string, StoredObjectTable>> = {
  assets: { keyColumns: ["storage_key"], variants: true, isPrivate: "t.is_private" },
  // A staging object: private when its rule is, and private when the rule is gone.
  upload_grants: {
    keyColumns: ["storage_key"],
    variants: false,
    // A grant a browser may still be posting to stays where the browser posts; it moves once it ends.
    movable: "NOT (t.status = 'PENDING' AND t.expires_at > now())",
    isPrivate:
      "COALESCE((SELECT p.is_private FROM upload_policies p WHERE p.id = t.upload_policy_id), true)",
  },
  // Generated files: exports and imports, personal-data exports, legal documents.
  transfer_jobs: {
    keyColumns: ["object_key", "input_object_key"],
    variants: false,
    isPrivate: "true",
  },
  data_export_requests: { keyColumns: ["object_key"], variants: false, isPrivate: "true" },
  legal_document_renders: { keyColumns: ["storage_key"], variants: false, isPrivate: "true" },
};

/** Whether a private object of any kind is at a location: a file, an invoice, an export, a bundle. */
export async function privateObjectAt(location: string): Promise<boolean> {
  for (const [table, { keyColumns, isPrivate }] of Object.entries(STORED_OBJECT_TABLES)) {
    const holds = keyColumns.map((column) => `t."${column}" IS NOT NULL`).join(" OR ");
    const rows = await prisma.$queryRawUnsafe<{ one: number }[]>(
      `SELECT 1 AS one FROM "${table}" t
        WHERE t.storage_target = $1 AND (${isPrivate}) AND (${holds}) LIMIT 1`,
      location,
    );
    if (rows.length > 0) return true;
  }
  return false;
}

/** A row at the source, as the migration reads it. */
export interface SourceRow {
  id: string;
  /** A digest of the whole row: a row that changes while its objects copy is not moved. */
  fingerprint: string;
  isPrivate: boolean;
  keys: string[];
}

function spec(table: string): StoredObjectTable {
  const found = STORED_OBJECT_TABLES[table];
  if (!found) throw new Error(`no object keys are registered for the table "${table}"`);
  return found;
}

const VARIANT_KEYS =
  "COALESCE((SELECT array_agg(v.value->>'key') FROM jsonb_each(CASE WHEN jsonb_typeof(t.variants::jsonb) = 'object' THEN t.variants::jsonb ELSE '{}'::jsonb END) v WHERE v.value->>'key' IS NOT NULL), ARRAY[]::text[])";

/** The next rows of one table at a location, after a cursor, in id order. */
export async function rowsAt(
  table: string,
  location: string,
  after: string,
  limit: number,
  upTo: string,
): Promise<SourceRow[]> {
  const s = spec(table);
  const columns = s.keyColumns.map((c) => `t."${c}"`).join(", ");
  const keys = s.variants ? `array_cat(ARRAY[${columns}], ${VARIANT_KEYS})` : `ARRAY[${columns}]`;
  const rows = await prisma.$queryRawUnsafe<
    { id: string; fingerprint: string; is_private: boolean; keys: (string | null)[] }[]
  >(
    `SELECT t.id::text AS id, md5(t::text) AS fingerprint, (${s.isPrivate}) AS is_private,
            ${keys} AS keys
       FROM "${table}" t
      WHERE t.storage_target = $1 AND t.id::text > $2 AND t.id::text <= $4${s.movable ? ` AND (${s.movable})` : ""}
      ORDER BY t.id::text
      LIMIT $3`,
    location,
    after,
    limit,
    upTo,
  );
  return rows.map((row) => ({
    id: row.id,
    fingerprint: row.fingerprint,
    isPrivate: row.is_private,
    keys: [...new Set(row.keys.filter((key): key is string => Boolean(key)))],
  }));
}

/** The highest id of a table's rows at a location: where a pass that starts now stops. */
export async function lastIdAt(table: string, location: string): Promise<string | null> {
  spec(table);
  const [row] = await prisma.$queryRawUnsafe<{ last: string | null }[]>(
    `SELECT max(t.id::text) AS last FROM "${table}" t WHERE t.storage_target = $1`,
    location,
  );
  return row?.last ?? null;
}

/** How many rows of each table name a location, and how many of them are private. */
export async function countRowsAt(
  tables: readonly string[],
  location: string,
): Promise<Record<string, { rows: number; private: number }>> {
  const out: Record<string, { rows: number; private: number }> = {};
  for (const table of tables) {
    const s = spec(table);
    const [row] = await prisma.$queryRawUnsafe<{ rows: bigint; private: bigint }[]>(
      `SELECT count(*) AS rows, count(*) FILTER (WHERE ${s.isPrivate}) AS private
         FROM "${table}" t WHERE t.storage_target = $1`,
      location,
    );
    out[table] = { rows: Number(row?.rows ?? 0), private: Number(row?.private ?? 0) };
  }
  return out;
}

/**
 * Move one row to the target, only if it is still at the source and still the
 * row whose objects were copied. False: it changed (or went) in between.
 */
export async function moveRow(
  table: string,
  id: string,
  source: string,
  target: string,
  fingerprint: string,
): Promise<boolean> {
  spec(table);
  const count = await prisma.$executeRawUnsafe(
    `UPDATE "${table}" t SET storage_target = $1
      WHERE t.id::text = $2 AND t.storage_target = $3 AND md5(t::text) = $4`,
    target,
    id,
    source,
    fingerprint,
  );
  return count === 1;
}

/** Whether any row at a location still names this object key, in any table. */
export async function keyReferencedAt(
  tables: readonly string[],
  location: string,
  key: string,
): Promise<boolean> {
  return keyReferenced(tables, key, location);
}

/** Whether any row, at any location, names the key (#178): an object nothing names is an orphan. */
export async function keyReferencedAnywhere(
  tables: readonly string[],
  key: string,
): Promise<boolean> {
  return keyReferenced(tables, key, null);
}

async function keyReferenced(
  tables: readonly string[],
  key: string,
  location: string | null,
): Promise<boolean> {
  for (const table of tables) {
    const s = spec(table);
    const direct = s.keyColumns.map((c) => `t."${c}" = $1`);
    if (s.variants) {
      direct.push(
        "EXISTS (SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(t.variants::jsonb) = 'object' " +
          "THEN t.variants::jsonb ELSE '{}'::jsonb END) v WHERE v.value->>'key' = $1)",
      );
    }
    const at = location === null ? "" : "t.storage_target = $2 AND ";
    const rows = await prisma.$queryRawUnsafe<{ one: number }[]>(
      `SELECT 1 AS one FROM "${table}" t WHERE ${at}(${direct.join(" OR ")}) LIMIT 1`,
      ...(location === null ? [key] : [key, location]),
    );
    if (rows.length > 0) return true;
  }
  return false;
}

// --- the migration's own rows ------------------------------------------------

/** Ask for a migration. Null: one is already queued or running (the partial unique index). */
export async function createStorageMigration(data: {
  source: string;
  target: string;
  dryRun: boolean;
  activate: boolean;
  startedById: string;
}): Promise<StorageMigration | null> {
  try {
    return await prisma.storageMigration.create({ data });
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

export function findStorageMigration(id: string): Promise<StorageMigration | null> {
  return prisma.storageMigration.findUnique({ where: { id } });
}

export function latestStorageMigration(): Promise<StorageMigration | null> {
  return prisma.storageMigration.findFirst({ orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
}

/** Migrations, newest first, after a cursor position; `take` is one more than the page. */
export function listStorageMigrations(after: CursorPosition | null, take: number) {
  return prisma.storageMigration.findMany({
    where: cursorWhere(after, { key: "createdAt" }),
    orderBy: cursorOrderBy({ key: "createdAt" }),
    take,
  });
}

export function updateStorageMigration(
  id: string,
  data: Prisma.StorageMigrationUpdateInput,
): Promise<StorageMigration> {
  return prisma.storageMigration.update({ where: { id }, data });
}

/** Move a migration from one status to another; false when it was not in `from`. */
export async function transitionStorageMigration(
  id: string,
  from: readonly StorageMigration["status"][],
  data: Prisma.StorageMigrationUpdateManyMutationInput,
): Promise<boolean> {
  const { count } = await prisma.storageMigration.updateMany({
    where: { id, status: { in: [...from] } },
    data,
  });
  return count === 1;
}

/** Claim the delete step of an ended migration, once: false when another request has. */
export async function claimSourceDeletion(
  id: string,
  ended: readonly StorageMigration["status"][],
  actorId: string,
): Promise<boolean> {
  const { count } = await prisma.storageMigration.updateMany({
    where: { id, status: { in: [...ended] }, dryRun: false, sourceDeleteRequestedAt: null },
    data: { sourceDeleteRequestedAt: new Date(), sourceDeletedById: actorId },
  });
  return count === 1;
}

export async function cancelRequested(id: string): Promise<boolean> {
  const row = await prisma.storageMigration.findUnique({
    where: { id },
    select: { cancelRequested: true },
  });
  return row?.cancelRequested ?? true;
}

export function recordMigrationItem(data: {
  migrationId: string;
  tableName: string;
  rowId: string;
  key: string;
  status: StorageMigrationItemStatus;
  bytes?: bigint | null;
  sha256?: string | null;
  wroteTarget?: boolean;
  error?: string | null;
}) {
  const { migrationId, tableName, rowId, key, ...rest } = data;
  return prisma.storageMigrationItem.upsert({
    where: { migrationId_tableName_rowId_key: { migrationId, tableName, rowId, key } },
    create: data,
    update: rest,
  });
}

/** The keys a migration copied or found present, which its delete step may remove at the source. */
export async function deletableKeys(migrationId: string): Promise<string[]> {
  const rows = await prisma.storageMigrationItem.findMany({
    where: { migrationId, status: { in: ["COPIED", "PRESENT"] } },
    select: { key: true },
    distinct: ["key"],
    orderBy: { key: "asc" },
  });
  return rows.map((row) => row.key);
}

/** The migrations that left a copy of this key at their source, and that source (#339). */
export async function migrationsWithSourceCopy(
  key: string,
): Promise<{ id: string; source: string }[]> {
  const rows = await prisma.storageMigrationItem.findMany({
    where: { key, status: { in: ["COPIED", "PRESENT"] } },
    select: { migration: { select: { id: true, source: true } } },
    distinct: ["migrationId"],
    orderBy: { migrationId: "asc" },
  });
  return rows.map((row) => row.migration);
}

/** Whether a migration that is queued, running or clearing its source names this location (#339). */
export async function migrationInFlightNames(location: string): Promise<boolean> {
  const row = await prisma.storageMigration.findFirst({
    where: {
      OR: [{ source: location }, { target: location }],
      AND: {
        OR: [
          { status: { in: ["QUEUED", "RUNNING"] } },
          { sourceDeleteRequestedAt: { not: null }, sourceDeletedAt: null },
        ],
      },
    },
    select: { id: true },
  });
  return row !== null;
}

/** Source clearings asked for and not finished: one waiting for writes in flight is run again (#178). */
export async function findPendingSourceDeletions(): Promise<string[]> {
  const rows = await prisma.storageMigration.findMany({
    where: { sourceDeleteRequestedAt: { not: null }, sourceDeletedAt: null },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => row.id);
}

export function markSourceDeleted(migrationId: string, key: string) {
  return prisma.storageMigrationItem.updateMany({
    where: { migrationId, key, status: { in: ["COPIED", "PRESENT"] } },
    data: { status: "SOURCE_DELETED" },
  });
}

/** What an activation switched: the locations before and after, and the rules that followed. */
export interface StorageActivation {
  activeFrom: string | null;
  activeTo: string;
  privateFrom: string | null;
  privateTo: string | null;
  policiesRepointed: number;
  /** The fallback and the mirror it switched off: neither may be the active location (#356). */
  fallbackOff?: string;
  mirrorOff?: string;
}

/**
 * Make a migration's target the active location, with everything that follows
 * from it, and write what was switched on the migration's own row. One
 * transaction: a worker that dies next leaves both or neither.
 */
export function activateMigrationTarget(migration: {
  id: string;
  source: string;
  target: string;
}): Promise<StorageActivation> {
  const { source, target } = migration;
  return prisma.$transaction(async (tx) => {
    const config = await tx.storageConfig.findUnique({ where: { id: STORAGE_CONFIG_ID } });
    const privateFrom = config?.privateLocation ?? null;
    const privateTo = privateFrom === source ? target : privateFrom;
    const fallbackOff = config?.fallbackLocation === target;
    const mirrorOff = config?.mirrorLocation === target;
    await tx.storageConfig.update({
      where: { id: STORAGE_CONFIG_ID },
      data: {
        activeLocation: target,
        privateLocation: privateTo,
        ...(fallbackOff ? { fallbackLocation: null } : {}),
        ...(mirrorOff ? { mirrorLocation: null } : {}),
      },
    });
    const { count } = await tx.uploadPolicy.updateMany({
      where: { storageTarget: source },
      data: { storageTarget: target },
    });
    const activation: StorageActivation = {
      activeFrom: config?.activeLocation ?? null,
      activeTo: target,
      privateFrom,
      privateTo,
      policiesRepointed: count,
      ...(fallbackOff ? { fallbackOff: target } : {}),
      ...(mirrorOff ? { mirrorOff: target } : {}),
    };
    await tx.storageMigration.update({
      where: { id: migration.id },
      data: { activated: { ...activation } },
    });
    return activation;
  });
}

export function setFallbackLocation(value: string | null) {
  return prisma.storageConfig.update({
    where: { id: STORAGE_CONFIG_ID },
    data: { fallbackLocation: value },
  });
}

/** Set the mirror, and remember the one it was: its copies are named by no row (#346). */
export function setMirrorLocation(value: string | null, formerMirrors: string[]) {
  return prisma.storageConfig.update({
    where: { id: STORAGE_CONFIG_ID },
    data: { mirrorLocation: value, formerMirrors },
  });
}
