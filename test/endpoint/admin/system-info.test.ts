import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { asAdmin, asDeveloper, asGuest } = await import("../../helpers/actors.js");
const { MIGRATIONS_DIR } = await import("../../../src/data/schema-state.js");
const { prisma } = await import("../../helpers/db.js");

/**
 * GET /admin/system/info — what this instance is running (M74 T74.5, #1149 D7).
 * Scenarios: docs/endpoints/scenarios/admin-system/GET_admin_system_info.md
 *
 * The version, the commit and the build date come from the image's
 * environment (`src/version.ts`), so the test sets them as the Dockerfile
 * would, and removes them after. `/health` and `/docs/json` are here too: the
 * three are one question, what the build says about itself, and to whom.
 */

const REPO = join(import.meta.dirname, "../../..");
// Values no schema or example holds, so a match can only be a leak.
const COMMIT = "d34db33fc0ffee0ddba11fee1dead0123abcde45";
const BUILT = {
  QUARKINO_VERSION: "7.31.59",
  QUARKINO_COMMIT: COMMIT,
  QUARKINO_BUILD_DATE: "2026-09-29T19:00:00Z",
};

function bake(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
}
afterEach(() => {
  for (const key of [...Object.keys(BUILT), "EXPOSE_VERSION"]) delete process.env[key];
});

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

const get = (url: string, cookie?: string) =>
  app.inject({ method: "GET", url, headers: cookie ? { cookie } : {} });

describe("GET /admin/system/info", () => {
  it("S1 reports the build, the schema against it, and the modules with their features (AC1)", async () => {
    bake(BUILT);
    const { cookie } = await asDeveloper(app);
    const res = await get("/admin/system/info", cookie);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const body = res.json();
    const shipped = readdirSync(MIGRATIONS_DIR).filter((name) =>
      statSync(join(MIGRATIONS_DIR, name)).isDirectory(),
    );
    expect(body).toMatchObject({
      version: "7.31.59",
      // The core's own build: the release, and no project's metadata (M82 T82.6).
      core: "7.31.59",
      build: null,
      commit: COMMIT,
      buildDate: "2026-09-29T19:00:00Z",
      node: process.version,
      migrations: { lastApplied: shipped.sort().at(-1), pending: 0, unknown: 0, failed: 0 },
    });
    const ids = app.moduleSelection.units.map((unit) => unit.id);
    expect(body.modules.map((m: { id: string }) => m.id)).toEqual(ids);
    const content = body.modules.find((m: { id: string }) => m.id === "content");
    expect(content.features).toEqual(
      app.moduleSelection.modules.find((m) => m.id === "content")!.features.map((f) => f.key),
    );
    expect(content.features.length).toBeGreaterThan(0);
  });

  it("S8 lists the deprecated extension points still in use: none here, then a module's (M76 T76.7)", async () => {
    const { cookie } = await asDeveloper(app);
    expect((await get("/admin/system/info", cookie)).json().deprecatedExtensionPoints).toEqual([]);

    const { defineModule } = await import("../../../src/modules/define.js");
    const { defineFilterPoint, defineValueFilter } =
      await import("../../../src/services/value-filters/define.js");
    const point = (id: string, lifecycle: object = {}) =>
      defineFilterPoint<string, object>({
        id,
        since: "1.0.0",
        description: "A word.",
        accepts: (value) => typeof value === "string",
        ...lifecycle,
      });
    const old = point("probe_dep.word.build", {
      stability: "deprecated",
      deprecatedIn: "1.2.0",
      replacement: "probe_dep.word.compose",
    });
    const owner = defineModule({
      id: "probe_dep",
      label: "Probe deprecation",
      description: "Renamed a point.",
      contributes: { filterPoints: [old, point("probe_dep.word.compose")] },
    });
    const user = defineModule({
      id: "probe_dep_user",
      label: "Probe user",
      description: "Still names the old point, twice.",
      dependsOn: ["probe_dep"],
      contributes: {
        valueFilters: [
          defineValueFilter(old, { key: "probe_dep_user.a", order: 10, apply: (word) => word }),
          defineValueFilter(old, { key: "probe_dep_user.b", order: 20, apply: (word) => word }),
        ],
      },
    });
    const probed = await buildApp({ modules: ["content", owner, user] });
    try {
      await probed.ready();
      const res = await probed.inject({
        method: "GET",
        url: "/admin/system/info",
        headers: { cookie: (await asDeveloper(probed)).cookie },
      });
      expect(res.json().deprecatedExtensionPoints).toEqual([
        {
          id: "probe_dep.word.build",
          kind: "filter",
          deprecatedIn: "1.2.0",
          replacement: "probe_dep.word.compose",
          uses: 2,
          by: ["probe_dep_user"],
        },
      ]);
    } finally {
      await probed.close();
    }
  });

  it("🔒 S2 refuses a guest, an ordinary admin and a super_admin (AC2, D74.7)", async () => {
    expect((await get("/admin/system/info", asGuest().cookie)).statusCode).toBe(401);
    const admin = await asAdmin(app, ["settings:manage"]);
    expect((await get("/admin/system/info", admin.cookie)).statusCode).toBe(403);
    const superAdmin = await asAdmin(app);
    expect((await get("/admin/system/info", superAdmin.cookie)).statusCode).toBe(403);
  });

  it("S3 reports a development checkout as 0.0.0-development with its commit, and never fails (AC4)", async () => {
    const { cookie } = await asDeveloper(app);
    const res = await get("/admin/system/info", cookie);
    expect(res.statusCode).toBe(200);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim();
    expect(res.json()).toMatchObject({
      version: "0.0.0-development",
      core: null,
      build: null,
      commit: head,
      buildDate: null,
    });
  });

  it("S9 splits a project's build into the core release it carries and its own (M82 T82.6, AC7)", async () => {
    bake({ ...BUILT, QUARKINO_VERSION: "7.31.59+trial.42" });
    const { cookie } = await asDeveloper(app);
    const res = await get("/admin/system/info", cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      version: "7.31.59+trial.42",
      core: "7.31.59",
      build: "trial.42",
    });
  });
});

describe("the last upgrade (M74 T74.8)", () => {
  it("S7 is null before the first run, then the newest run: where a failed one stopped, and never its error", async () => {
    const { cookie } = await asDeveloper(app);
    await prisma.instanceUpgrade.deleteMany();
    expect((await get("/admin/system/info", cookie)).json()).toMatchObject({ lastUpgrade: null });

    const started = new Date("2026-09-29T18:00:00Z");
    await prisma.instanceUpgrade.create({
      data: {
        fromVersion: "1.0.0",
        toVersion: "1.1.0",
        status: "COMPLETED",
        startedAt: started,
        finishedAt: new Date("2026-09-29T18:00:42Z"),
        notification: "delivered",
      },
    });
    await prisma.instanceUpgrade.create({
      data: {
        fromVersion: "1.1.0",
        toVersion: "1.2.0",
        status: "FAILED",
        startedAt: new Date("2026-09-29T19:00:00Z"),
        finishedAt: new Date("2026-09-29T19:00:07Z"),
        failedPhase: "migrate",
        failedMigration: "20260929190000_probe",
        error: "relation probe_secret_detail does not exist",
        notification: "queued",
      },
    });
    try {
      const res = await get("/admin/system/info", cookie);
      expect(res.statusCode).toBe(200);
      expect(res.json().lastUpgrade).toEqual({
        fromVersion: "1.1.0",
        toVersion: "1.2.0",
        status: "FAILED",
        startedAt: "2026-09-29T19:00:00.000Z",
        finishedAt: "2026-09-29T19:00:07.000Z",
        failedPhase: "migrate",
        failedMigration: "20260929190000_probe",
        notification: "queued",
      });
      expect(res.body).not.toContain("probe_secret_detail");
    } finally {
      await prisma.instanceUpgrade.deleteMany();
    }
  });
});

describe("what the public surfaces say about the build", () => {
  it("🔒 S4 /health names no version unless EXPOSE_VERSION is true, and never the commit (AC3)", async () => {
    bake(BUILT);
    expect((await get("/health")).json()).not.toHaveProperty("version");

    bake({ EXPOSE_VERSION: "true" });
    const exposing = await buildApp();
    await exposing.ready();
    try {
      const res = await exposing.inject({ method: "GET", url: "/health" });
      expect(res.json()).toMatchObject({ status: "ok", version: "7.31.59" });
      expect(res.body).not.toContain(COMMIT.slice(0, 12));
    } finally {
      await exposing.close();
    }
    // 12.2 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("🔒 S5 /docs/json carries neither the release version nor the commit (AC7)", async () => {
    bake(BUILT);
    const res = await get("/docs/json");
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("7.31.59");
    expect(res.body).not.toContain(COMMIT.slice(0, 12));
  });

  it("S6 has one reader of the baked variables in src/ (AC9)", () => {
    const readers: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "generated") walk(path);
        } else if (
          /\.ts$/.test(name) &&
          /QUARKINO_(VERSION|COMMIT|BUILD_DATE)\b/.test(readFileSync(path, "utf8"))
        ) {
          readers.push(relative(REPO, path));
        }
      }
    };
    walk(join(REPO, "src"));
    expect(readers).toEqual(["src/version.ts"]);
  });
});
