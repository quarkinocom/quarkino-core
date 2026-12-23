import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { plantIran } = await import("../../helpers/division-packs.js");
const { enqueueDivisionPackJob } = await import("../../../src/lib/queue/queues.js");
const { runDivisionPackJob, installDivisionPackNow } =
  await import("../../../src/services/geo/packs/division-pack.service.js");
const { findDivisionPack } = await import("../../../src/services/geo/packs/registry.js");

/**
 * The division packs' admin routes (the proposal's step 5): what the panel's
 * Packs tab lists, and the install and uninstall it queues. The job itself is
 * run here by calling what the worker calls.
 */

const URL = "/admin/division-packs";
let app: FastifyInstance;
const ir = findDivisionPack("ir")!;
const cities = ir.rows.filter((row) => row.level === "CITY").length;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  vi.mocked(enqueueDivisionPackJob).mockClear();
});

const call = (cookie: string | undefined, method: "GET" | "POST", path: string) =>
  app.inject({ method, url: `${URL}${path}`, headers: cookie ? { cookie } : {} });

const ROUTES: Array<["GET" | "POST", string]> = [
  ["GET", ""],
  ["GET", "/ir"],
  ["POST", "/ir/install"],
  ["POST", "/ir/uninstall"],
  ["POST", "/ir/uninstall?dryRun=true"],
];

describe("the division packs' gate", () => {
  it("S1 401 — refuses a caller who is not signed in, on every route", async () => {
    for (const [method, path] of ROUTES) {
      expect((await call(undefined, method, path)).statusCode, `${method} ${path}`).toBe(401);
    }
  });

  it("S2 403 — refuses an operator without `settings:manage` on every route, and its holder passes", async () => {
    // The refusal alone proves nothing (#691): a resource no capability expands to
    // answers 403 to everybody. The same routes are reached by the grant that carries it.
    const refused = await asAdminWithout(app, "settings:manage");
    for (const [method, path] of ROUTES) {
      expect((await call(refused.cookie, method, path)).statusCode, `${method} ${path}`).toBe(403);
    }
    const allowed = await asAdminWithCapability(app, ["settings:manage"]);
    expect((await call(allowed.cookie, "GET", "")).statusCode).toBe(200);
    await plantIran();
    expect((await call(allowed.cookie, "POST", "/ir/install")).statusCode).toBe(202);
  });
});

describe("GET /admin/division-packs and /{key}", () => {
  it("S3 200 — every pack the image carries, with its source and licence, none installed", async () => {
    const admin = await asAdmin(app);
    const res = await call(admin.cookie, "GET", "");
    expect(res.statusCode).toBe(200);
    const items = res.json().items;
    expect(items.map((item: { key: string }) => item.key)).toEqual([
      "ir",
      "ir-tehran-neighbourhoods",
    ]);
    expect(items[0]).toMatchObject({
      key: "ir",
      title: "Iran: provinces and cities",
      country: "IR",
      levels: ["PROVINCE", "CITY"],
      requires: [],
      license: "CC0-1.0",
      attribution: null,
      version: ir.version,
      rowCount: ir.rows.length,
      install: null,
    });
    expect(items[0].sources[0]).toEqual({
      name: "Wikidata",
      url: "https://www.wikidata.org/",
      license: "CC0-1.0",
      retrieved: ir.sources[0]!.retrieved,
    });
    expect(items[1].requires).toEqual(["ir"]);
  });

  it("S4 200 — one pack in the request's language, with its places in the tree", async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: `${URL}/ir`,
      headers: { cookie: admin.cookie, "accept-language": "fa" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      title: "ایران: استان‌ها و شهرها",
      inTree: { total: 0, retired: 0 },
    });
  });

  it("S5 404 — a key the image does not carry; 400 — a key that is not one", async () => {
    const admin = await asAdmin(app);
    expect(expectError(await call(admin.cookie, "GET", "/xx"), 404).key).toBe(
      "division_packs.not_found",
    );
    expect(expectError(await call(admin.cookie, "POST", "/xx/install"), 404).key).toBe(
      "division_packs.not_found",
    );
    expect((await call(admin.cookie, "GET", "/Not_A_Key")).statusCode).toBe(400);
  });
});

describe("POST /admin/division-packs/{key}/install", () => {
  beforeEach(async () => {
    await plantIran();
  });

  it("S6 202 — queues the job; the job installs the pack, and the list says so", async () => {
    const admin = await asAdmin(app);
    const res = await call(admin.cookie, "POST", "/ir/install");
    expect(res.statusCode).toBe(202);
    expect(res.json().install).toMatchObject({ status: "INSTALLING", version: null });
    expect(enqueueDivisionPackJob).toHaveBeenCalledWith({ key: "ir", action: "install" });
    // Round trip: the row says who asked; the audit log says what was asked for.
    expect(
      await prisma.divisionPackInstall.findUniqueOrThrow({ where: { key: "ir" } }),
    ).toMatchObject({
      requestedById: admin.id,
    });
    expect(
      await prisma.auditLog.count({ where: { action: "division_pack.requested", targetId: "ir" } }),
    ).toBe(1);

    await runDivisionPackJob({ key: "ir", action: "install" });
    const after = (await call(admin.cookie, "GET", "/ir")).json();
    expect(after.install).toMatchObject({
      status: "INSTALLED",
      version: ir.version,
      rowCount: cities,
      error: null,
      updateAvailable: false,
    });
    expect(after.inTree).toEqual({ total: cities, retired: 0 });
    expect(
      await prisma.auditLog.count({ where: { action: "division_pack.finished", targetId: "ir" } }),
    ).toBe(1);
  });

  it("S7 409 — while a job runs; and a pack whose required pack is not installed", async () => {
    const admin = await asAdmin(app);
    await call(admin.cookie, "POST", "/ir/install");
    expect(expectError(await call(admin.cookie, "POST", "/ir/install"), 409).key).toBe(
      "division_packs.busy",
    );
    expect(expectError(await call(admin.cookie, "POST", "/ir/uninstall"), 409).key).toBe(
      "division_packs.busy",
    );
    expect(
      expectError(await call(admin.cookie, "POST", "/ir-tehran-neighbourhoods/install"), 409).key,
    ).toBe("division_packs.requires");
    expect(enqueueDivisionPackJob).toHaveBeenCalledTimes(1);
  });
});

describe("POST /admin/division-packs/{key}/install, over an import's places", () => {
  /** Two of the pack's cities, made first by a spreadsheet import under their kernel provinces. */
  async function importedCities() {
    const tree = await plantIran();
    const isoOf = new Map(ir.rows.filter((row) => row.iso).map((row) => [row.key, row.iso!]));
    const picked = ir.rows
      .filter((row) => row.level === "CITY" && tree.provinces.has(isoOf.get(row.parent) ?? ""))
      .slice(0, 2);
    const made = [];
    for (const [index, row] of picked.entries()) {
      const province = tree.provinces.get(isoOf.get(row.parent)!)!;
      const parent = await prisma.division.findUniqueOrThrow({ where: { id: province.id } });
      made.push(
        await prisma.division.create({
          data: {
            level: "CITY",
            name: row.names.en!,
            sourceKey: `custom:city-${index}`,
            parentId: parent.id,
            path: `${parent.path}${parent.id}/`,
            depth: parent.depth + 1,
          },
        }),
      );
    }
    return { picked, made };
  }

  it("S11 202 — the job refuses, listing every place that stops it, and writes nothing; adopt=true takes them over", async () => {
    const admin = await asAdmin(app);
    const { picked, made } = await importedCities();
    expect(picked).toHaveLength(2);

    await call(admin.cookie, "POST", "/ir/install");
    await runDivisionPackJob({ key: "ir", action: "install" });
    const refused = (await call(admin.cookie, "GET", "/ir")).json();
    expect(refused.install).toMatchObject({ status: "FAILED", version: null });
    expect(refused.install.error).toMatch(/2 place\(s\) already held/);
    expect(refused.install.conflicts).toEqual(
      picked.map((row, index) => ({
        key: row.key,
        name: row.names.en,
        level: "CITY",
        heldBy: `custom:city-${index}`,
      })),
    );
    expect(refused.inTree).toEqual({ total: 0, retired: 0 });

    const res = await call(admin.cookie, "POST", "/ir/install?adopt=true");
    expect(res.statusCode).toBe(202);
    expect(enqueueDivisionPackJob).toHaveBeenLastCalledWith({
      key: "ir",
      action: "install",
      adopt: true,
    });
    await runDivisionPackJob({ key: "ir", action: "install", adopt: true });
    const after = (await call(admin.cookie, "GET", "/ir")).json();
    expect(after.install).toMatchObject({ status: "INSTALLED", error: null, conflicts: [] });
    for (const [index, place] of made.entries()) {
      expect(await prisma.division.findUniqueOrThrow({ where: { id: place.id } })).toMatchObject({
        sourceKey: picked[index]!.key,
        packKey: null,
      });
    }
  });

  it("in this process (a recipe, the CLI): refused with 409 division_packs.conflicts, the install's row listing them", async () => {
    await importedCities();
    await expect(installDivisionPackNow("ir", null)).rejects.toMatchObject({
      messageKey: "division_packs.conflicts",
    });
    const install = await prisma.divisionPackInstall.findUniqueOrThrow({ where: { key: "ir" } });
    expect(install.status).toBe("FAILED");
    expect(install.conflicts).toHaveLength(2);
  });

  it("S12 400 — an adopt that is not a boolean", async () => {
    const admin = await asAdmin(app);
    expect((await call(admin.cookie, "POST", "/ir/install?adopt=sometimes")).statusCode).toBe(400);
    expect(enqueueDivisionPackJob).not.toHaveBeenCalled();
  });
});

describe("POST /admin/division-packs/{key}/uninstall", () => {
  beforeEach(async () => {
    await plantIran();
    await call((await asAdmin(app)).cookie, "POST", "/ir/install");
    await runDivisionPackJob({ key: "ir", action: "install" });
  });

  it("S8 200 — a dry run says what would be deleted and retired, and changes nothing", async () => {
    const admin = await asAdmin(app);
    const res = await call(admin.cookie, "POST", "/ir/uninstall?dryRun=true");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      deleted: cities,
      retired: 0,
      because: { address: 0, shippingZone: 0, promotion: 0, placeBelow: 0 },
      // The kernel's 31 provinces: not the pack's, so they stay, with the names it gave them.
      namesKept: 31,
    });
    expect(await prisma.division.count({ where: { packKey: "ir" } })).toBe(cities);
    expect(enqueueDivisionPackJob).toHaveBeenCalledTimes(1);
  });

  it("S9 202 — queues the uninstall; the job deletes the pack's places and its install", async () => {
    const admin = await asAdmin(app);
    const res = await call(admin.cookie, "POST", "/ir/uninstall");
    expect(res.statusCode).toBe(202);
    expect(res.json().install.status).toBe("UNINSTALLING");
    expect(enqueueDivisionPackJob).toHaveBeenLastCalledWith({ key: "ir", action: "uninstall" });
    await runDivisionPackJob({ key: "ir", action: "uninstall" });
    expect((await call(admin.cookie, "GET", "/ir")).json()).toMatchObject({
      install: null,
      inTree: { total: 0, retired: 0 },
    });
  });

  it("S10 409 — a pack not installed; a pack another installed pack requires", async () => {
    const admin = await asAdmin(app);
    expect(
      expectError(await call(admin.cookie, "POST", "/ir-tehran-neighbourhoods/uninstall"), 409).key,
    ).toBe("division_packs.not_installed");
    await call(admin.cookie, "POST", "/ir-tehran-neighbourhoods/install");
    await runDivisionPackJob({ key: "ir-tehran-neighbourhoods", action: "install" });
    expect(expectError(await call(admin.cookie, "POST", "/ir/uninstall"), 409).key).toBe(
      "division_packs.required_by",
    );
    expect(
      expectError(await call(admin.cookie, "POST", "/ir/uninstall?dryRun=true"), 409).key,
    ).toBe("division_packs.required_by");
  });
});
