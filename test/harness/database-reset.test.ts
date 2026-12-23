import { afterEach, describe, expect, it } from "vitest";
import { NEVER_TRUNCATED, prisma, resetDatabase, truncatedTableNames } from "../helpers/db.js";
import { systemPolicies } from "../../src/services/media/policy-defaults.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * `resetDatabase()` is derived from the schema, not written by hand (#684).
 *
 * The defect this file closes was not a leak anybody could see. Measured
 * against the FK graph, the hand-written list of 132 table names plus the 48
 * tables `TRUNCATE … CASCADE` reached through their foreign keys covered every
 * table but two, and both of those were deliberate. What was wrong was the
 * CLAIM: a list typed into a source file asserts something about the schema
 * that only the schema is entitled to assert, and the next model with no
 * foreign key inherits the hole silently.
 *
 * The symptom is the expensive part, and M51 met it: a leftover row collides
 * with a fixture, a record is deduplicated away, and **a different test fails
 * on a count that has nothing to do with it**. The failure points at the wrong
 * file.
 */
describe("the database reset is derived from the schema (#684)", () => {
  /**
   * A table with no foreign key at all is the shape that used to survive: it is
   * named by nothing and cascaded to by nothing.
   *
   * Created and dropped inside the test rather than declared in the schema,
   * because the property under test is "a table the helper has never heard of
   * is still emptied" — a table added to `schema.prisma` would be a table
   * somebody could have remembered to list.
   */
  const ORPHAN = "m53_orphan_probe";

  afterEach(async () => {
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "${ORPHAN}"`);
  });

  it("empties a table with no foreign key, with no edit to any helper", async () => {
    await prisma.$executeRawUnsafe(
      `CREATE TABLE IF NOT EXISTS "${ORPHAN}" (id text PRIMARY KEY, note text NOT NULL)`,
    );
    await prisma.$executeRawUnsafe(`INSERT INTO "${ORPHAN}" (id, note) VALUES ('a', 'leftover')`);

    const before = await countIn(ORPHAN);
    expect(before, "the probe row must exist before the reset, or this asserts nothing").toBe(1);

    await resetDatabase();

    expect(
      await countIn(ORPHAN),
      `"${ORPHAN}" has no foreign key, so nothing names it and nothing cascades to it. ` +
        `A reset that misses it is the defect #684 describes.`,
    ).toBe(0);
  });

  it("truncates every table the SCHEMA declares, or excludes it on purpose", async () => {
    // The independent instrument. Comparing the derived list against another
    // catalogue read would compare a declaration with itself; `prisma/schema/`
    // is a different source of truth, and it is the one whose claim the old
    // hand-written list was standing in for.
    const declared = mappedTableNames();
    expect(
      declared.length,
      "the schema parse found nothing — check the @@map pattern",
    ).toBeGreaterThan(150);

    const truncated = new Set(await truncatedTableNames());
    const missed = declared.filter((t) => !truncated.has(t) && !NEVER_TRUNCATED.has(t));

    expect(
      missed,
      `the schema declares these tables and the derivation neither NAMES nor excludes them. ` +
        `Being reached by CASCADE is not enough — that is what made the old list a claim about ` +
        `the schema rather than a reading of it:\n  ` +
        missed.join("\n  "),
    ).toEqual([]);
  });

  it("covers the tables the schema does NOT declare, which is where the hole was", async () => {
    // 182 tables exist and 175 carry an `@@map`. The remainder are the ones a
    // schema-only derivation would miss, which is why the reset reads the
    // catalogue rather than the schema.
    const truncated = new Set(await truncatedTableNames());
    const unmapped = (await publicTables()).filter(
      (t) => !mappedTableNames().includes(t) && !NEVER_TRUNCATED.has(t),
    );
    for (const table of unmapped) {
      expect(truncated.has(table), `"${table}" exists in the database and nothing empties it`).toBe(
        true,
      );
    }
  });

  it("names a reason for every table it refuses to truncate", () => {
    // The exclusions are the only hand-written part left (#684 AC5), so they
    // are the part that has to justify itself. A key with an empty reason is an
    // exclusion nobody has to defend.
    for (const [table, reason] of NEVER_TRUNCATED) {
      expect(reason.length, `"${table}" is excluded from the reset with no reason`).toBeGreaterThan(
        30,
      );
    }
    expect([...NEVER_TRUNCATED.keys()].sort()).toEqual(["_prisma_migrations", "upload_policies"]);
  });

  // -------------------------------------------------------------------------
  // The invariants the reset restores rather than merely leaves standing.
  // Each was documented in a comment and checked by nothing (#684 AC6).
  // -------------------------------------------------------------------------

  it("restores the root organisation, which the migration says cannot be absent", async () => {
    await resetDatabase();
    const root = await prisma.organization.findUnique({ where: { id: ROOT_ORGANIZATION_ID } });
    expect(root?.isRoot).toBe(true);
  });

  it("restores each system upload policy to its DECLARED state, not merely to standing", async () => {
    const [first] = systemPolicies();
    expect(
      first,
      "there must be at least one system policy for this to assert anything",
    ).toBeTruthy();

    await resetDatabase();
    // Loosen a rule the way a test would, then prove the next reset takes it
    // back. A policy left standing but EDITED is the trap the comment on the
    // helper describes: the next file inherits a rule it never agreed to.
    await prisma.uploadPolicy.update({
      where: { key: first!.key },
      data: { maxBytes: 999_999_999 },
    });
    await resetDatabase();

    const restored = await prisma.uploadPolicy.findUnique({ where: { key: first!.key } });
    expect(restored?.maxBytes).toBe(first!.maxBytes);
  });

  it("🔴 restores where each system policy stores its files, which its declaration leaves unset", async () => {
    // A migration that activates a new location repoints every upload rule that
    // named the old one (#158 C). The declaration does not name a location, so a
    // restore that rewrites only declared fields left the next file's uploads
    // pointed at a location that file never configured: a 500 on every upload.
    await resetDatabase();
    await prisma.uploadPolicy.updateMany({
      where: { isSystem: true },
      data: { storageTarget: "a_location_this_file_configured" },
    });
    await resetDatabase();

    const repointed = await prisma.uploadPolicy.count({
      where: { isSystem: true, storageTarget: { not: null } },
    });
    expect(repointed).toBe(0);
  });

  it("🔴 forgets the storage configuration a previous file's rows loaded into memory", async () => {
    // A file that builds its app before its first reset loads the storage
    // configuration the previous file left behind (#158). The reset empties the
    // table, but the snapshot in memory kept naming a location the previous file
    // configured, and every upload of the next file was a 500 until the refresh.
    const storage = await import("../../src/lib/storage/s3-storage.js");
    const fallbackBefore = storage.activeLocation();
    storage.setStorageRuntime({ activeLocation: "a_location_this_file_configured" });

    await resetDatabase();

    expect(storage.activeLocation()).toBe(fallbackBefore);
  });

  it("drops a policy a test created, and keeps the system ones", async () => {
    await resetDatabase();
    await prisma.uploadPolicy.create({
      data: {
        key: "m53-probe-policy",
        name: "probe",
        isSystem: false,
        maxBytes: 1024,
        kindMaxBytes: {},
        renditionSet: [],
        allowedMimeTypes: ["image/png"],
      },
    });
    await resetDatabase();

    expect(await prisma.uploadPolicy.count({ where: { key: "m53-probe-policy" } })).toBe(0);
    expect(await prisma.uploadPolicy.count({ where: { isSystem: true } })).toBe(
      systemPolicies().length,
    );
  });

  it("restores the seeded reference data every test stands on", async () => {
    await resetDatabase();
    // Units of measure, stock reasons and the numbering series are written by
    // MIGRATIONS rather than by the seed, so a database without them is one no
    // real instance ever looks like — and the default stock location belongs to
    // the root organisation, which is why it is restored after it.
    expect(await prisma.unitOfMeasure.count()).toBeGreaterThan(0);
    expect(await prisma.stockReason.count()).toBeGreaterThan(0);
    expect(await prisma.numberingSeries.count()).toBeGreaterThan(0);
    expect(
      await prisma.stockLocation.count({ where: { organizationId: ROOT_ORGANIZATION_ID } }),
    ).toBeGreaterThan(0);
  });

  it("drops a unique index a profile field left behind, because TRUNCATE does not undo DDL", async () => {
    await resetDatabase();
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX "users_profile_m53probe_unique_idx" ON "users" ((1)) WHERE false`,
    );
    await resetDatabase();

    const rows = await prisma.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes
       WHERE tablename = 'users' AND indexname LIKE 'users_profile_%_unique_idx'`;
    expect(rows.map((r) => r.indexname)).toEqual([]);
  });
});

async function countIn(table: string): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT count(*) AS n FROM "${table}"`,
  );
  return Number(rows[0]?.n ?? 0);
}

/** Every ordinary table in the `public` schema, which is what the reset addresses. */
async function publicTables(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ name: string }[]>`
    SELECT c.relname AS name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY c.relname`;
  return rows.map((r) => r.name);
}

/**
 * The table names `prisma/schema/` declares, read from the files themselves.
 *
 * Deliberately a second source of truth from the one the reset uses: the reset
 * derives from the database catalogue, and this derives from the schema, so a
 * derivation that quietly stopped matching (a wrong `relkind`, a wrong schema
 * name, an exclusion added by accident) fails here rather than passing against
 * itself.
 */
function mappedTableNames(): string[] {
  const schema = readSchemaSources();
  // `model` blocks only. Enums carry `@@map` too, and counting theirs would
  // demand the reset truncate a type rather than a table.
  return [...schema.matchAll(/^model\s+\w+\s*\{([\s\S]*?)^\}/gm)]
    .map((block) => /^\s*@@map\("([^"]+)"\)/m.exec(block[1]!)?.[1])
    .filter((name): name is string => name !== undefined);
}
