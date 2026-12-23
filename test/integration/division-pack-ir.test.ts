import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { plantIran } = await import("../helpers/division-packs.js");
const { findDivisionPack } = await import("../../src/services/geo/packs/registry.js");
const { enqueueDivisionPackJob } = await import("../../src/lib/queue/queues.js");
const service = await import("../../src/services/geo/packs/division-pack.service.js");

/**
 * The shipped Iran packs, end to end through the service the job runs: the
 * provinces are bound and never duplicated, every place has a Persian name, and
 * an uninstall leaves the kernel's 31 provinces as they were.
 */

const ir = findDivisionPack("ir")!;
const neighbourhoods = findDivisionPack("ir-tehran-neighbourhoods")!;
const cities = ir.rows.filter((row) => row.level === "CITY").length;

const provinces = () =>
  prisma.division.count({ where: { level: "PROVINCE", parent: { countryCode: "IR" } } });

beforeEach(async () => {
  await resetDatabase();
  vi.mocked(enqueueDivisionPackJob).mockClear();
  await plantIran();
});

describe("the Iran packs", () => {
  it("installs ir: 31 provinces bound, its cities under them, every place named in Persian", async () => {
    expect(await provinces()).toBe(31);
    await service.requestDivisionPackInstall("ir", null, "en");
    expect(enqueueDivisionPackJob).toHaveBeenCalledWith({ key: "ir", action: "install" });
    await service.runDivisionPackJob({ key: "ir", action: "install" });

    expect(await provinces()).toBe(31);
    expect(await prisma.division.count({ where: { packKey: "ir", level: "CITY" } })).toBe(cities);
    expect(await prisma.division.count({ where: { packKey: "ir", level: "PROVINCE" } })).toBe(0);
    // A Persian name on every place of Iran below the country, the provinces included.
    const unnamed = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "divisions" d
       WHERE d."level" IN ('PROVINCE', 'CITY')
         AND NOT EXISTS (SELECT 1 FROM "translations" t
                          WHERE t."entity_type" = 'division' AND t."entity_id" = d."id" AND t."locale" = 'fa')
    `;
    expect(Number(unnamed[0]!.n)).toBe(0);
    // No orphan: every city sits under a province of Iran.
    const orphans = await prisma.division.count({
      where: { packKey: "ir", parent: { level: { not: "PROVINCE" } } },
    });
    expect(orphans).toBe(0);
    expect(await service.getDivisionPackForAdmin("ir", "fa")).toMatchObject({
      title: "ایران: استان‌ها و شهرها",
      install: {
        status: "INSTALLED",
        version: ir.version,
        rowCount: cities,
        updateAvailable: false,
      },
      inTree: { total: cities, retired: 0 },
    });
  });

  it("installs the Tehran neighbourhoods only after ir, and uninstalls ir only after them", async () => {
    await expect(
      service.requestDivisionPackInstall("ir-tehran-neighbourhoods", null, "en"),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "division_packs.requires" });

    await service.requestDivisionPackInstall("ir", null, "en");
    await service.runDivisionPackJob({ key: "ir", action: "install" });
    await service.requestDivisionPackInstall("ir-tehran-neighbourhoods", null, "en");
    await service.runDivisionPackJob({ key: "ir-tehran-neighbourhoods", action: "install" });
    expect(
      await prisma.division.count({
        where: { packKey: "ir-tehran-neighbourhoods", level: "NEIGHBOURHOOD" },
      }),
    ).toBe(neighbourhoods.rows.length);

    await expect(service.requestDivisionPackUninstall("ir", null, "en")).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "division_packs.required_by",
    });

    await service.requestDivisionPackUninstall("ir-tehran-neighbourhoods", null, "en");
    await service.runDivisionPackJob({ key: "ir-tehran-neighbourhoods", action: "uninstall" });
    expect(await service.previewDivisionPackUninstall("ir")).toMatchObject({
      deleted: cities,
      retired: 0,
      namesKept: 31,
    });
    await service.requestDivisionPackUninstall("ir", null, "en");
    await service.runDivisionPackJob({ key: "ir", action: "uninstall" });

    // Every place the packs made is gone; the kernel's provinces stay, and keep
    // the Persian names the pack gave them, as the uninstall's counts said.
    expect(await prisma.division.count({ where: { packKey: { not: null } } })).toBe(0);
    expect(await provinces()).toBe(31);
    const named = await prisma.translation.count({
      where: {
        entityType: "division",
        locale: "fa",
        entityId: {
          in: (await prisma.division.findMany({ where: { level: "PROVINCE" } })).map((d) => d.id),
        },
      },
    });
    expect(named).toBeGreaterThan(0);
    expect(await prisma.divisionPackInstall.count()).toBe(0);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "division_pack.finished", targetId: "ir" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.metadata).toMatchObject({ job: "uninstall", namesKept: 31 });
  });

  it("refuses a second job while one is running, and marks a failed one with why", async () => {
    await service.requestDivisionPackInstall("ir", null, "en");
    await expect(service.requestDivisionPackInstall("ir", null, "en")).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "division_packs.busy",
    });
    await service.failDivisionPackJob({ key: "ir", action: "install" }, "connection lost\nstack");
    expect(
      await prisma.divisionPackInstall.findUniqueOrThrow({ where: { key: "ir" } }),
    ).toMatchObject({
      status: "FAILED",
      version: null,
      error: "connection lost",
    });
    // A failed job can be asked for again.
    await service.requestDivisionPackInstall("ir", null, "en");
  });

  it("after an upgrade, queues an update for an installed pack the image carries at another version", async () => {
    await prisma.divisionPackInstall.createMany({
      data: [
        { key: "ir", version: "2020.1.1", status: "INSTALLED" },
        { key: "ir-tehran-neighbourhoods", version: neighbourhoods.version, status: "INSTALLED" },
      ],
    });
    expect(await service.queueDivisionPackUpdates()).toEqual(["ir"]);
    expect(enqueueDivisionPackJob).toHaveBeenCalledTimes(1);
    expect(
      await prisma.divisionPackInstall.findUniqueOrThrow({ where: { key: "ir" } }),
    ).toMatchObject({
      status: "INSTALLING",
    });
    // Asked again before the worker ran: already queued, not queued twice.
    expect(await service.queueDivisionPackUpdates()).toEqual([]);
  });

  it("an update never queues a pack nobody installed", async () => {
    expect(await service.queueDivisionPackUpdates()).toEqual([]);
    expect(enqueueDivisionPackJob).not.toHaveBeenCalled();
  });
});
