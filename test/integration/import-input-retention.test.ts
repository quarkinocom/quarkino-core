import { beforeEach, describe, expect, it } from "vitest";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The retention of an import's uploaded file (F-078, D42.7).
 *
 * `inputPurgedAt` was declared for the upload and nothing wrote it, so every
 * uploaded file of customers, prices or entries was kept for ever. The sweep
 * deletes the object on the window of a generated export file, keeps the row
 * (that an import happened is an audit fact) and says so in the audit log.
 *
 * Every assertion reads the fake store AND the row, because each half can be
 * right while the other is not: an object deleted whose row still names it is a
 * dangling key, and a row marked whose object survived is a copy of somebody's
 * data nothing will ever collect.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { purgeExpiredImportInputs } = await import("../../src/services/import/retention.js");
const { fileTtlDays } = await import("../../src/services/export/export.service.js");
const { AuditAction } = await import("../../src/services/audit/audit.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

await composeFirstParty();

const DAY = 24 * 60 * 60 * 1000;

const objects = new Map<string, Buffer>();
/** Keys whose delete throws, for the storage-failure case. */
const failing = new Set<string>();
const storage = {
  delete: async (key: string) => {
    if (failing.has(key)) throw new Error("storage unavailable");
    objects.delete(key);
  },
} as unknown as MediaStorage;

let requestedById: string;

beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  failing.clear();
  requestedById = (await prisma.user.create({ data: { email: "importer@actors.test" } })).id;
});

type Status = "QUEUED" | "PREVIEWED" | "RUNNING" | "READY" | "FAILED";

/** An import job whose upload is in the fake store, last settled `ageDays` ago. */
async function importJob(
  key: string,
  options: { status: Status; finishedDaysAgo?: number; createdDaysAgo?: number },
) {
  const now = Date.now();
  objects.set(key, Buffer.from("email\r\nsomebody@example.test\r\n"));
  return prisma.transferJob.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      direction: "IMPORT",
      format: "CSV",
      definitionKey: "people.customers",
      requestedById,
      status: options.status,
      rowCount: 1,
      inputObjectKey: key,
      inputSizeBytes: 31,
      inputFileName: "customers.csv",
      inputHeader: ["Email"],
      createdAt: new Date(now - (options.createdDaysAgo ?? options.finishedDaysAgo ?? 0) * DAY),
      finishedAt:
        options.finishedDaysAgo === undefined
          ? null
          : new Date(now - options.finishedDaysAgo * DAY),
    },
  });
}

describe("🔴 F-078 — an import's upload is deleted on the export file's window", () => {
  it("🔴 deletes the object of a finished import past the window, and marks the row", async () => {
    const ttl = await fileTtlDays();
    const job = await importJob("imports/old.csv", { status: "READY", finishedDaysAgo: ttl + 3 });

    const swept = await purgeExpiredImportInputs(storage);

    expect(swept).toEqual({ purged: 1, failed: 0 });
    expect(objects.has("imports/old.csv"), "the file is gone from storage").toBe(false);

    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.inputPurgedAt, "the row says when").not.toBeNull();
    expect(row.inputObjectKey).toBeNull();
    expect(row.inputSizeBytes).toBeNull();
    // The row outlives its file: the header is what the failure report is read
    // with, and the name and counts say that an import happened.
    expect(row.inputFileName).toBe("customers.csv");
    expect(row.inputHeader).toEqual(["Email"]);
    expect(row.rowCount).toBe(1);
    expect(row.status).toBe("READY");

    const audit = await prisma.auditLog.findMany({ where: { targetId: job.id } });
    const purged = audit.filter((entry) => entry.action === AuditAction.TransferFilePurged);
    expect(purged).toHaveLength(1);
    expect(purged[0]!.metadata).toMatchObject({
      definitionKey: "people.customers",
      file: "import_upload",
      rowCount: 1,
    });
    // Ids and counts, never the file's values.
    expect(JSON.stringify(audit)).not.toContain("somebody@example.test");
  });

  it("🔴 measures an abandoned upload from its creation, and an abandoned preview from the preview", async () => {
    const ttl = await fileTtlDays();
    const neverPreviewed = await importJob("imports/never.csv", {
      status: "QUEUED",
      createdDaysAgo: ttl + 2,
    });
    const abandonedPreview = await importJob("imports/previewed.csv", {
      status: "PREVIEWED",
      createdDaysAgo: ttl + 30,
      finishedDaysAgo: 1,
    });

    const swept = await purgeExpiredImportInputs(storage);

    expect(swept.purged).toBe(1);
    expect(objects.has("imports/never.csv")).toBe(false);
    expect(
      (await prisma.transferJob.findUniqueOrThrow({ where: { id: neverPreviewed.id } }))
        .inputPurgedAt,
    ).not.toBeNull();
    // Created long ago but previewed yesterday: the operator is still on it.
    expect(objects.has("imports/previewed.csv")).toBe(true);
    const kept = await prisma.transferJob.findUniqueOrThrow({
      where: { id: abandonedPreview.id },
    });
    expect(kept.inputPurgedAt).toBeNull();
    expect(kept.inputObjectKey).toBe("imports/previewed.csv");
  });

  it("🔴 leaves a RUNNING import and a recent one alone", async () => {
    const ttl = await fileTtlDays();
    const running = await importJob("imports/running.csv", {
      status: "RUNNING",
      createdDaysAgo: ttl + 10,
    });
    const recent = await importJob("imports/recent.csv", { status: "READY", finishedDaysAgo: 1 });

    const swept = await purgeExpiredImportInputs(storage);

    expect(swept).toEqual({ purged: 0, failed: 0 });
    expect(objects.has("imports/running.csv"), "an apply is reading it").toBe(true);
    expect(objects.has("imports/recent.csv")).toBe(true);
    for (const job of [running, recent]) {
      const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(row.inputPurgedAt).toBeNull();
      expect(row.inputObjectKey).not.toBeNull();
    }
    expect(await prisma.auditLog.count({ where: { action: AuditAction.TransferFilePurged } })).toBe(
      0,
    );
  });

  it("🔴 a storage failure leaves the row for the next run, which then purges it", async () => {
    const ttl = await fileTtlDays();
    const job = await importJob("imports/stuck.csv", {
      status: "FAILED",
      finishedDaysAgo: ttl + 1,
    });
    failing.add("imports/stuck.csv");

    const first = await purgeExpiredImportInputs(storage);
    expect(first).toEqual({ purged: 0, failed: 1 });
    expect(objects.has("imports/stuck.csv"), "the object survived").toBe(true);
    const stuck = await prisma.transferJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(stuck.inputPurgedAt, "and the row does not claim otherwise").toBeNull();
    expect(stuck.inputObjectKey).toBe("imports/stuck.csv");
    expect(await prisma.auditLog.count({ where: { action: AuditAction.TransferFilePurged } })).toBe(
      0,
    );

    failing.clear();
    const second = await purgeExpiredImportInputs(storage);
    expect(second).toEqual({ purged: 1, failed: 0 });
    expect(objects.has("imports/stuck.csv")).toBe(false);
    expect(
      (await prisma.transferJob.findUniqueOrThrow({ where: { id: job.id } })).inputPurgedAt,
    ).not.toBeNull();
  });

  it("changes nothing on a second sweep", async () => {
    const ttl = await fileTtlDays();
    await importJob("imports/once.csv", { status: "READY", finishedDaysAgo: ttl + 3 });

    expect((await purgeExpiredImportInputs(storage)).purged).toBe(1);
    expect(await purgeExpiredImportInputs(storage)).toEqual({ purged: 0, failed: 0 });
    expect(await prisma.auditLog.count({ where: { action: AuditAction.TransferFilePurged } })).toBe(
      1,
    );
  });

  it("does not touch an export job, whose file is the other sweep's", async () => {
    const ttl = await fileTtlDays();
    objects.set("exports/file.csv", Buffer.from("x"));
    await prisma.transferJob.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        direction: "EXPORT",
        format: "CSV",
        definitionKey: "people.customers",
        requestedById,
        status: "READY",
        objectKey: "exports/file.csv",
        finishedAt: new Date(Date.now() - (ttl + 5) * DAY),
      },
    });

    expect(await purgeExpiredImportInputs(storage)).toEqual({ purged: 0, failed: 0 });
    expect(objects.has("exports/file.csv")).toBe(true);
  });
});
