import type { PrismaClient } from "../../generated/prisma/client.js";
import { envBaseLocation, storageForTarget } from "../../lib/storage/s3-storage.js";
import { seedStorageConfig } from "../../repositories/storage/storage-config.repository.js";

/**
 * Give every stored object's row the location it was written to (#158, decision D).
 *
 * Run by every upgrade, beside the secrets, and idempotent: a second run finds
 * no row without a location. A row-writing SQL migration could not do it,
 * because the answer is in the ENVIRONMENT — `MEDIA_STORAGE_MODE` named the
 * place every row older than #158 was written to — and a migration does not
 * see the environment.
 *
 * ## It looks before it writes
 *
 * Stamping is a claim about where bytes are. If the operator changed the mode
 * before upgrading, the environment now names a place the old objects never
 * were, and stamping that would make the mistake permanent. So a sample of the
 * newest unstamped assets is looked up at that location first, and a single
 * one missing refuses the whole step, naming the location and the fix. A
 * store that cannot be asked at all also refuses: "unknown" is not "here".
 *
 * Seeded placeholder rows (`seed-…` checksums) never had an object, so they
 * have no location to record: they are left out of the sample and unstamped,
 * which is also what keeps the reference data the same on every instance.
 */

/** How many of the newest unstamped assets are looked up before anything is written. */
export const STAMP_SAMPLE_SIZE = 5;

export interface StampReport {
  /** The location unstamped rows were given — the one the environment's mode names. */
  location: string;
  /** The active location stored after this run (the seed, or what was already there). */
  activeLocation: string;
  /**
   * Rows stamped, per table (its SQL name). All zero on a second run. Every
   * table with a `storage_target` column is here, a module's included.
   */
  stamped: Record<string, number>;
}

export class StorageStampRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageStampRefused";
  }
}

export interface StampDeps {
  env?: Record<string, string | undefined>;
  /** Whether an object exists at a location; the driver's `headObject` in production. */
  exists?: (location: string, key: string) => Promise<boolean>;
}

const defaultExists = async (location: string, key: string) =>
  (await storageForTarget(location).headObject(key)) !== null;

export async function stampStorageLocations(
  client: PrismaClient,
  deps: StampDeps = {},
): Promise<StampReport> {
  const location = envBaseLocation(deps.env ?? process.env);
  const exists = deps.exists ?? defaultExists;

  const sample = await client.asset.findMany({
    where: { storageTarget: null, NOT: { checksum: { startsWith: "seed-" } } },
    orderBy: { createdAt: "desc" },
    take: STAMP_SAMPLE_SIZE,
    select: { id: true, storageKey: true },
  });
  for (const asset of sample) {
    let found: boolean;
    try {
      found = await exists(location, asset.storageKey);
    } catch (error) {
      throw new StorageStampRefused(
        `The storage step could not reach location "${location}" to check where existing files ` +
          `are (${(error as Error).message}). Nothing was written; run the upgrade again once the ` +
          `store answers.`,
      );
    }
    if (!found) {
      throw new StorageStampRefused(
        `Asset ${asset.id} (${asset.storageKey}) is not at location "${location}", which ` +
          `MEDIA_STORAGE_MODE names. Files written before this upgrade are wherever the mode ` +
          `pointed when they were uploaded: set MEDIA_STORAGE_MODE back to that value and run the ` +
          `upgrade again. Nothing was written.`,
      );
    }
  }

  const config = await seedStorageConfig(location, client);
  const stamped: Record<string, number> = {};
  stamped.assets = (
    await client.asset.updateMany({
      where: { storageTarget: null, NOT: { checksum: { startsWith: "seed-" } } },
      data: { storageTarget: location },
    })
  ).count;
  // A grant in flight was minted against its policy's target, or the default.
  stamped.upload_grants = await client.$executeRaw`
    UPDATE upload_grants g
       SET storage_target = COALESCE(p.storage_target, ${location})
      FROM upload_policies p
     WHERE g.upload_policy_id = p.id AND g.storage_target IS NULL`;
  // Every other table that records a location, found in the SCHEMA rather than
  // listed here: a module's table (an invoice's rendering is commerce's) is
  // stamped without the kernel naming it, and a table a later release adds is
  // stamped without anybody remembering to add it. The rule is the same for
  // all of them: a null was written where the environment pointed.
  for (const table of await tablesRecordingLocation(client)) {
    if (table === "assets" || table === "upload_grants") continue;
    if (LOCATION_RULE_TABLES.has(table)) continue;
    stamped[table] = await client.$executeRawUnsafe(
      `UPDATE "${table}" SET storage_target = $1 WHERE storage_target IS NULL`,
      location,
    );
  }
  return { location, activeLocation: config.activeLocation, stamped };
}

const TABLE_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * Tables whose `storage_target` is a RULE (where new files should go), not a
 * record of where one is: there a null means "no rule", and stamping it would
 * invent one. `test/integration/storage-stamp.test.ts` pins the set of tables
 * the stamp writes, so a new table with the column makes its author choose.
 */
export const LOCATION_RULE_TABLES: ReadonlySet<string> = new Set(["upload_policies"]);

/** The tables of this schema with a `storage_target` column, by their SQL names. */
export async function tablesRecordingLocation(client: PrismaClient): Promise<string[]> {
  const rows = await client.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
     WHERE table_schema = current_schema() AND column_name = 'storage_target'
     ORDER BY table_name`;
  // Names come from the catalogue, not from a caller; the check still refuses
  // anything that is not a plain identifier before it reaches the statement.
  return rows.map((row) => row.table_name).filter((name) => TABLE_NAME.test(name));
}
