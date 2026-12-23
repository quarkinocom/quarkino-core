import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { anAssetIn } from "../helpers/assets.js";
import {
  LOCATION_RULE_TABLES,
  STAMP_SAMPLE_SIZE,
  tablesRecordingLocation,
  StorageStampRefused,
  stampStorageLocations,
} from "../../src/services/storage/storage-backfill.service.js";

/**
 * The upgrade's storage step (#158, decision D): every row learns where its
 * object was written, and the step looks before it claims.
 *
 * Scenario-first:
 *   ST1. 🔴 an unstamped asset gets the location the environment's mode names,
 *        and the active location is seeded from it — once.
 *   ST2. 🔴 a second run with ANOTHER mode moves nothing: neither the stamped
 *        rows nor the active location.
 *   ST3. 🔴 an object missing at that location refuses the step and writes nothing.
 *   ST4. a store that cannot be asked refuses too: unknown is not "here".
 *   ST5. seeded placeholders, which never had an object, do not block it.
 */
const ROOT = "org_root";
const IN_PROCESS = { MEDIA_STORAGE_MODE: "in_process" };
const DIRECT = { MEDIA_STORAGE_MODE: "direct" };
const everywhere = async () => true;

beforeEach(async () => {
  await resetDatabase();
});

describe("ST1/ST2 — stamping, once", () => {
  it("🔴 stamps unstamped rows with the mode's location and seeds the active location", async () => {
    const id = await anAssetIn(ROOT);
    const report = await stampStorageLocations(prisma, { env: IN_PROCESS, exists: everywhere });
    expect(report.location).toBe("local");
    expect(report.activeLocation).toBe("local");
    expect(report.stamped.assets).toBe(1);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id } })).storageTarget).toBe("local");
    expect(
      (await prisma.storageConfig.findUniqueOrThrow({ where: { id: "instance" } })).activeLocation,
    ).toBe("local");
  });

  it("🔴 a second run under another mode moves nothing", async () => {
    const id = await anAssetIn(ROOT);
    await stampStorageLocations(prisma, { env: IN_PROCESS, exists: everywhere });
    const again = await stampStorageLocations(prisma, { env: DIRECT, exists: everywhere });
    expect(again.stamped.assets).toBe(0);
    expect(again.activeLocation).toBe("local");
    expect((await prisma.asset.findUniqueOrThrow({ where: { id } })).storageTarget).toBe("local");
  });

  it("stamps a row that already names a location? never — it keeps its own", async () => {
    const id = await anAssetIn(ROOT);
    await prisma.asset.update({ where: { id }, data: { storageTarget: "docs" } });
    await stampStorageLocations(prisma, { env: DIRECT, exists: everywhere });
    expect((await prisma.asset.findUniqueOrThrow({ where: { id } })).storageTarget).toBe("docs");
  });
});

describe("ST3/ST4 — it looks before it claims", () => {
  it("🔴 refuses when a sampled object is not at the mode's location, and writes nothing", async () => {
    const id = await anAssetIn(ROOT);
    const missing = await anAssetIn(ROOT);
    const key = (await prisma.asset.findUniqueOrThrow({ where: { id: missing } })).storageKey;
    await expect(
      stampStorageLocations(prisma, { env: DIRECT, exists: async (_l, k) => k !== key }),
    ).rejects.toThrow(StorageStampRefused);
    await expect(
      stampStorageLocations(prisma, { env: DIRECT, exists: async (_l, k) => k !== key }),
    ).rejects.toThrow(/is not at location "s3".*MEDIA_STORAGE_MODE/s);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id } })).storageTarget).toBeNull();
    expect(await prisma.storageConfig.count()).toBe(0);
  });

  it("refuses when the store cannot be asked", async () => {
    await anAssetIn(ROOT);
    await expect(
      stampStorageLocations(prisma, {
        env: DIRECT,
        exists: async () => {
          throw new Error("connect ECONNREFUSED");
        },
      }),
    ).rejects.toThrow(/could not reach location "s3"/);
  });

  it("looks at the newest few, not the whole library", async () => {
    for (let i = 0; i < STAMP_SAMPLE_SIZE + 3; i++) await anAssetIn(ROOT);
    let asked = 0;
    await stampStorageLocations(prisma, {
      env: DIRECT,
      exists: async () => {
        asked++;
        return true;
      },
    });
    expect(asked).toBe(STAMP_SAMPLE_SIZE);
  });
});

describe("ST5 — placeholders", () => {
  it("a seeded placeholder with no object does not block the step", async () => {
    const id = await anAssetIn(ROOT);
    await prisma.asset.update({ where: { id }, data: { checksum: "seed-logo" } });
    const report = await stampStorageLocations(prisma, {
      env: DIRECT,
      exists: async () => false,
    });
    // Not stamped either: it has no object, so no location to record.
    expect(report.stamped.assets).toBe(0);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id } })).storageTarget).toBeNull();
  });
});

describe("ST6 — every table that records a location, a module's included", () => {
  it("🔴 the stamp writes exactly these tables, and never a rule", async () => {
    const tables = await tablesRecordingLocation(prisma);
    const stamped = tables.filter((t) => !LOCATION_RULE_TABLES.has(t));
    // A new table with a `storage_target` column fails here until its author
    // says whether its null means "where the environment pointed" or "no rule".
    expect(stamped).toEqual([
      "assets",
      "data_export_requests",
      "legal_document_renders",
      "transfer_jobs",
      "upload_grants",
    ]);
    const report = await stampStorageLocations(prisma, { env: DIRECT, exists: everywhere });
    expect(Object.keys(report.stamped).sort()).toEqual(stamped);
  });

  it("🔴 a policy with no target keeps none", async () => {
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { storageTarget: null } });
    await stampStorageLocations(prisma, { env: DIRECT, exists: everywhere });
    expect(
      (await prisma.uploadPolicy.findUniqueOrThrow({ where: { id: policy.id } })).storageTarget,
    ).toBeNull();
  });
});
