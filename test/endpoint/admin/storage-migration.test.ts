import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";
import { memoryStorage } from "../../helpers/storage.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

/** One in-memory store per location name: what reached which location is visible. */
const stores = vi.hoisted(() => ({ byName: new Map<string, unknown>() }));
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/lib/storage/s3-storage.js")>();
  const of = (name: string | null) => {
    const key = name || real.envBaseLocation();
    if (!stores.byName.has(key)) stores.byName.set(key, memoryStorage(key));
    return stores.byName.get(key) as MediaStorage;
  };
  return { ...real, storageForTarget: of, rawStorageFor: of };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { resetMediaStorage, storageRuntime, withWindow } =
  await import("../../../src/lib/storage/s3-storage.js");
const { seedStorageConfig } =
  await import("../../../src/repositories/storage/storage-config.repository.js");
const { STORED_OBJECT_TABLES, createStorageMigration } =
  await import("../../../src/repositories/storage/storage-migration.repository.js");
const { LOCATION_RULE_TABLES, tablesRecordingLocation } =
  await import("../../../src/services/storage/storage-backfill.service.js");
const { enqueueStorageMigration } = await import("../../../src/lib/queue/queues.js");
const { removeLeftCopies } = await import("../../../src/services/storage/left-copies.service.js");
const migration = await import("../../../src/services/storage/storage-migration.service.js");

/**
 * Migrations between storage locations, and the window around them (#158 B, C).
 *
 *   M0. every table that records a location has its object keys registered.
 *   M1. 🔒 refused without `storage:migrate`, and to a company's operator.
 *   M2. 🔴 a dry run counts per kind and changes nothing, in the stores or the rows.
 *   M3. 🔴 a migration copies the original and every rendition, verified, then
 *       moves the row; the source keeps its copies; the end is audited.
 *   M4. 🔴 a different object at the target is never overwritten: the row stays.
 *   M5. 🔴 a row that changes, or goes, between its copy and its move is not
 *       moved by that pass; the copies are removed; the next pass takes it.
 *   M6. 🔴 two names for one store, a second migration in flight, and a public
 *       target for private files are refused.
 *   M7. 🔴 resumable: a job that died half way is taken again and finishes.
 *   M8. 🔴 activation drains the source, repoints the rules and the private
 *       location, and sweeps the rows written to the source meanwhile.
 *   M9. cancel stops between rows; a finished migration is not cancellable.
 *   M10. 🔴 the source's copies are removed only on request, only when nothing
 *        points at the source, and only keys no row there still names.
 *   M14. 🔴 a mirror that was switched off still loses a deleted file's copy.
 *   M11. 🔴 the fallback and mirror locations: validated, audited, in the status.
 */

const BASE = "/admin/storage";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

function target(name: string, isPublic = false, bucket = `${name}-bucket`) {
  const prefix = `MEDIA_TARGET_${name.toUpperCase()}_`;
  vi.stubEnv(`${prefix}ENDPOINT`, "https://objects.example.net");
  vi.stubEnv(`${prefix}REGION`, "eu-1");
  vi.stubEnv(`${prefix}BUCKET`, bucket);
  vi.stubEnv(`${prefix}ACCESS_KEY_ID`, "id");
  vi.stubEnv(`${prefix}SECRET_ACCESS_KEY`, "secret");
  vi.stubEnv(`${prefix}PUBLIC`, isPublic ? "true" : "false");
  vi.stubEnv(`${prefix}PUBLIC_BASE_URL`, `https://cdn.example.net/${name}`);
}

const store = (name: string) => {
  if (!stores.byName.has(name)) stores.byName.set(name, memoryStorage(name));
  return stores.byName.get(name) as ReturnType<typeof memoryStorage>;
};

beforeEach(async () => {
  await resetDatabase();
  vi.unstubAllEnvs();
  resetMediaStorage();
  stores.byName.clear();
  vi.mocked(enqueueStorageMigration).mockReset();
  migration.setBetweenCopyAndFlipForTests(null);
  migration.setMigrationSettleForTests(async () => undefined);
  await seedStorageConfig("alpha");
  target("alpha");
  target("beta");
});

let sequence = 0;
/** An image at a location, with its original and two renditions stored there. */
async function anImage(location: string, options: { isPrivate?: boolean; store?: boolean } = {}) {
  sequence += 1;
  const original = `media/${sequence}.png`;
  const variants = {
    thumb: { key: `media/${sequence}-thumb.webp`, width: 1, height: 1, format: "webp" },
    full: { key: `media/${sequence}-full.webp`, width: 2, height: 2, format: "webp" },
  };
  if (options.store !== false) {
    store(location).objects.set(original, Buffer.from(`original ${sequence}`));
    store(location).objects.set(variants.thumb.key, Buffer.from(`thumb ${sequence}`));
    store(location).objects.set(variants.full.key, Buffer.from(`full ${sequence}`));
  }
  return prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey: original,
      mimeType: "image/png",
      sizeBytes: 10,
      originalName: "a.png",
      checksum: `sum-${sequence}`,
      storageTarget: location,
      isPrivate: options.isPrivate ?? false,
      variants,
    },
  });
}

const send = (cookie: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

/** Ask for a migration through the API, then run the worker's job in this process. */
async function migrate(cookie: string, payload: object) {
  const res = await send(cookie, "POST", `${BASE}/migrations`, payload);
  expect(res.statusCode, res.body).toBe(202);
  const id = res.json().migration.id as string;
  await migration.runMigration(id);
  return prisma.storageMigration.findUniqueOrThrow({ where: { id } });
}

describe("POST /admin/storage/migrations — M0, every stored kind is known", () => {
  it("registers the object keys of every table that records a location", async () => {
    const tables = (await tablesRecordingLocation()).filter((t) => !LOCATION_RULE_TABLES.has(t));
    expect(Object.keys(STORED_OBJECT_TABLES).sort()).toEqual([...tables].sort());
  });
});

describe("POST /admin/storage/migrations — M1, who may", () => {
  it("🔒 refuses without storage:migrate; the status reader cannot start one", async () => {
    const reader = await asAdminWithCapability(app, ["storage:status", "storage:configure"]);
    const payload = { source: "alpha", target: "beta" };
    expectError(await send(reader.cookie, "POST", `${BASE}/migrations`, payload), 403);
    const mover = await asAdminWithCapability(app, ["storage:migrate"]);
    expect((await send(mover.cookie, "POST", `${BASE}/migrations`, payload)).statusCode).toBe(202);
  });

  it("🔒 cancelling and clearing a source need storage:migrate too, not storage:configure (#178)", async () => {
    const admin = await asAdmin(app);
    const started = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "beta",
    });
    const id = started.json().migration.id as string;
    const configurer = await asAdminWithCapability(app, ["storage:status", "storage:configure"]);
    for (const step of ["cancel", "delete-source"]) {
      expectError(await send(configurer.cookie, "POST", `${BASE}/migrations/${id}/${step}`), 403);
    }
    // The mover passes the permission: what it meets is the migration's own state.
    const mover = await asAdminWithCapability(app, ["storage:migrate"]);
    const clear = await send(mover.cookie, "POST", `${BASE}/migrations/${id}/delete-source`);
    expectError(clear, 409);
    expect(clear.json().error.key).toBe("storage.migration_not_completed");
    const cancel = await send(mover.cookie, "POST", `${BASE}/migrations/${id}/cancel`);
    expect(cancel.statusCode, cancel.body).toBe(200);
    const row = await prisma.storageMigration.findUniqueOrThrow({ where: { id } });
    expect(row.cancelRequested).toBe(true);
  });

  it("🔒 refuses a company's operator who holds it: the files are the instance's", async () => {
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const operator = await asOperatorIn(app, company, ["storage:migrate", "storage:configure"]);
    for (const [method, url, payload] of [
      ["POST", `${BASE}/migrations`, { source: "alpha", target: "beta" }],
      ["GET", `${BASE}/migrations`],
      ["PUT", `${BASE}/fallback`, { location: null }],
      ["PUT", `${BASE}/mirror`, { location: null }],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { ...operator.headers, cookie: operator.cookie },
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().error.key).toBe("storage.instance_only");
    }
  });

  it("answers 401 to a caller who is not signed in, on every route", async () => {
    for (const [method, url] of [
      ["POST", `${BASE}/migrations`],
      ["GET", `${BASE}/migrations`],
      ["GET", `${BASE}/migrations/x`],
      ["POST", `${BASE}/migrations/x/cancel`],
      ["POST", `${BASE}/migrations/x/delete-source`],
      ["PUT", `${BASE}/fallback`],
      ["PUT", `${BASE}/mirror`],
    ] as const) {
      const res = await app.inject({ method, url, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe("POST /admin/storage/migrations — M2, a dry run", () => {
  it("🔴 counts what would move, per kind, and changes nothing", async () => {
    const admin = await asAdmin(app);
    await anImage("alpha");
    await anImage("alpha", { isPrivate: true });
    const before = await prisma.asset.findMany({ orderBy: { id: "asc" } });
    const bytes = new Map(store("alpha").objects);

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta", dryRun: true });

    expect(run.status).toBe("COMPLETED");
    expect(run.rowsTotal).toBe(2);
    expect(run.tables).toMatchObject({ assets: { rows: 2, private: 1 } });
    expect(run.rowsMoved).toBe(0);
    expect(await prisma.asset.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    expect(store("alpha").objects).toEqual(bytes);
    expect(store("beta").objects.size).toBe(0);
  });
});

describe("POST /admin/storage/migrations — M3, a migration", () => {
  it("🔴 copies the original and every rendition, verified, then moves the row", async () => {
    const admin = await asAdmin(app);
    const asset = await anImage("alpha");

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });

    expect(run.status).toBe("COMPLETED");
    expect(run.rowsMoved).toBe(1);
    expect(run.objectsCopied).toBe(3);
    const moved = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(moved.storageTarget).toBe("beta");
    for (const key of [
      asset.storageKey,
      `media/${sequence}-thumb.webp`,
      `media/${sequence}-full.webp`,
    ]) {
      expect(store("beta").objects.get(key)).toEqual(store("alpha").objects.get(key));
    }
    // The source keeps its copies: removing them is a separate step.
    expect(store("alpha").objects.size).toBe(3);
    const items = await prisma.storageMigrationItem.findMany({ where: { migrationId: run.id } });
    expect(items.map((i) => i.status)).toEqual(["COPIED", "COPIED", "COPIED"]);
    expect(items.every((i) => /^[0-9a-f]{64}$/.test(i.sha256 ?? ""))).toBe(true);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "storage_migration.finished", targetId: run.id },
    });
    expect(audit?.metadata).toMatchObject({ status: "COMPLETED", rowsMoved: 1 });
  });

  it("moves a staging upload whose object is gone, and a generated file's row", async () => {
    const admin = await asAdmin(app);
    const org = await prisma.organization.findFirstOrThrow();
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    await prisma.uploadGrant.create({
      data: {
        organizationId: org.id,
        uploadPolicyId: policy.id,
        storageKey: "staging/gone.png",
        storageTarget: "alpha",
        declaredMimeType: "image/png",
        declaredSizeBytes: 4,
        originalName: "gone.png",
        status: "SWEPT",
        expiresAt: new Date(),
      },
    });

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });

    expect(run.status).toBe("COMPLETED");
    expect(await prisma.uploadGrant.count({ where: { storageTarget: "beta" } })).toBe(1);
  });

  it("🔴 leaves an asset whose original is missing at the source, and fails", async () => {
    const admin = await asAdmin(app);
    const asset = await anImage("alpha", { store: false });

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });

    expect(run.status).toBe("FAILED");
    expect(run.rowsFailed).toBe(1);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } })).storageTarget).toBe(
      "alpha",
    );
  });
});

describe("POST /admin/storage/migrations — M4, the target already holds the key", () => {
  it("🔴 keeps identical bytes, and never overwrites different ones", async () => {
    const admin = await asAdmin(app);
    const same = await anImage("alpha");
    store("beta").objects.set(
      same.storageKey,
      Buffer.from(store("alpha").objects.get(same.storageKey)!),
    );
    const other = await anImage("alpha");
    store("beta").objects.set(other.storageKey, Buffer.from("somebody else's bytes"));

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });

    expect(run.status).toBe("FAILED");
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: same.id } })).storageTarget).toBe(
      "beta",
    );
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: other.id } })).storageTarget).toBe(
      "alpha",
    );
    expect(store("beta").objects.get(other.storageKey)?.toString()).toBe("somebody else's bytes");
    const failed = await prisma.storageMigrationItem.findFirstOrThrow({
      where: { migrationId: run.id, key: other.storageKey },
    });
    expect(failed).toMatchObject({ status: "FAILED" });
    expect(failed.error).toMatch(/different object/);
    // The renditions this pass copied for the failed row were removed again.
    expect(store("beta").objects.has(`media/${sequence}-thumb.webp`)).toBe(false);
  });
});

describe("POST /admin/storage/migrations — M4b, a copy that does not read back the same", () => {
  it("🔴 is removed, and the row stays at the source", async () => {
    const admin = await asAdmin(app);
    const asset = await anImage("alpha");
    const beta = store("beta");
    const honest = beta.putStream.bind(beta);
    beta.putStream = async (input) => {
      const key = await honest(input);
      beta.objects.set(key, Buffer.concat([beta.objects.get(key)!, Buffer.from("!")]));
      return key;
    };

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });

    expect(run.status).toBe("FAILED");
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } })).storageTarget).toBe(
      "alpha",
    );
    expect(beta.objects.size).toBe(0);
    const item = await prisma.storageMigrationItem.findFirstOrThrow({
      where: { migrationId: run.id, key: asset.storageKey },
    });
    expect(item.error).toMatch(/read back/);
  });
});

describe("POST /admin/storage/migrations — M5, a row that changes during its copy", () => {
  it("🔴 is not moved by that pass; its copies go; the next pass moves it as it is now", async () => {
    const admin = await asAdmin(app);
    const asset = await anImage("alpha");
    let rendezvous = 0;
    migration.setBetweenCopyAndFlipForTests(async (_table, row) => {
      if (row.id !== asset.id || rendezvous++ > 0) return;
      // A new focal point re-cuts the crop at the same key, between copy and flip.
      store("alpha").objects.set(`media/${sequence}-full.webp`, Buffer.from("re-cut"));
      await prisma.asset.update({ where: { id: asset.id }, data: { focalX: 0.2, focalY: 0.8 } });
      // Proof the copy was there before the flip was refused.
      expect(store("beta").objects.has(`media/${sequence}-full.webp`)).toBe(true);
    });

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });

    expect(run.status).toBe("COMPLETED");
    expect(run.rowsSkipped).toBe(1);
    expect(run.rowsMoved).toBe(1);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } })).storageTarget).toBe(
      "beta",
    );
    expect(store("beta").objects.get(`media/${sequence}-full.webp`)?.toString()).toBe("re-cut");
  });

  it("🔴 a row deleted between copy and flip leaves nothing behind at the target", async () => {
    const admin = await asAdmin(app);
    const asset = await anImage("alpha");
    migration.setBetweenCopyAndFlipForTests(async (_table, row) => {
      if (row.id === asset.id) await prisma.asset.delete({ where: { id: asset.id } });
    });

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });

    expect(run.status).toBe("COMPLETED");
    expect(run.rowsMoved).toBe(0);
    expect(store("beta").objects.size).toBe(0);
  });
});

describe("POST /admin/storage/migrations — M6, refused before it starts", () => {
  it("🔴 two names for one store", async () => {
    const admin = await asAdmin(app);
    target("gamma", false, "alpha-bucket");
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "gamma",
    });
    expectError(res, 409);
    expect(res.json().error.key).toBe("storage.migration_same_store");
  });

  it("🔴 a second migration while one is in flight", async () => {
    const admin = await asAdmin(app);
    const payload = { source: "alpha", target: "beta" };
    expect((await send(admin.cookie, "POST", `${BASE}/migrations`, payload)).statusCode).toBe(202);
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, payload);
    expectError(res, 409);
    expect(res.json().error.key).toBe("storage.migration_in_progress");
  });

  it("🔴 a public target while the source holds private files, at start and per row", async () => {
    const admin = await asAdmin(app);
    target("open", true);
    const secret = await anImage("alpha", { isPrivate: true });
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "open",
    });
    expectError(res, 409);
    expect(res.json().error.key).toBe("storage.migration_private_to_public");

    // A file made private after the start is caught by the row's own check.
    const row = await createStorageMigration({
      source: "alpha",
      target: "open",
      dryRun: false,
      activate: false,
      startedById: admin.id,
    });
    await migration.runMigration(row!.id);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: secret.id } })).storageTarget).toBe(
      "alpha",
    );
    expect(store("open").objects.size).toBe(0);
  });

  it("an unknown location is 404", async () => {
    const admin = await asAdmin(app);
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "nowhere",
    });
    expectError(res, 404);
    expect(res.json().error.key).toBe("storage.location_not_found");
  });
});

describe("POST /admin/storage/migrations — M7, resumable", () => {
  it("🔴 a job that died half way is taken again and finishes", async () => {
    const admin = await asAdmin(app);
    const first = await anImage("alpha");
    const second = await anImage("alpha");
    migration.setBetweenCopyAndFlipForTests(async (_table, row) => {
      if (row.id === second.id) throw new Error("the worker died");
    });
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "beta",
    });
    const id = res.json().migration.id as string;
    await expect(migration.runMigration(id)).rejects.toThrow("the worker died");
    expect((await prisma.storageMigration.findUniqueOrThrow({ where: { id } })).status).toBe(
      "RUNNING",
    );

    migration.setBetweenCopyAndFlipForTests(null);
    await migration.runMigration(id);

    const run = await prisma.storageMigration.findUniqueOrThrow({ where: { id } });
    expect(run.status).toBe("COMPLETED");
    for (const asset of [first, second]) {
      expect(
        (await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } })).storageTarget,
      ).toBe("beta");
    }
  });
});

describe("POST /admin/storage/migrations — M8, activation", () => {
  it("🔴 drains, activates, repoints, and sweeps what was written to the source meanwhile", async () => {
    const admin = await asAdmin(app);
    await prisma.storageConfig.update({
      where: { id: "instance" },
      data: { privateLocation: "alpha" },
    });
    await prisma.uploadPolicy.updateMany({
      where: { key: "default" },
      data: { storageTarget: "alpha" },
    });
    await anImage("alpha");
    let late: { id: string } | undefined;
    migration.setMigrationSettleForTests(async () => {
      // A process that had not reloaded yet wrote one more file to the source.
      late = await anImage("alpha");
    });

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta", activate: true });

    expect(run.status).toBe("COMPLETED");
    const config = await prisma.storageConfig.findUniqueOrThrow({ where: { id: "instance" } });
    expect(config).toMatchObject({ activeLocation: "beta", privateLocation: "beta" });
    expect(storageRuntime().activeLocation).toBe("beta");
    expect(
      (await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } })).storageTarget,
    ).toBe("beta");
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: late!.id } })).storageTarget).toBe(
      "beta",
    );
    expect(await prisma.asset.count({ where: { storageTarget: "alpha" } })).toBe(0);
  });

  const switched = {
    activeFrom: "alpha",
    activeTo: "beta",
    privateFrom: null,
    privateTo: null,
    policiesRepointed: 0,
  };

  it("🔴 one that activated and then failed its last sweep says what it activated (#356)", async () => {
    const admin = await asAdmin(app);
    await anImage("alpha");
    migration.setMigrationSettleForTests(async () => {
      await anImage("alpha", { store: false });
    });
    const run = await migrate(admin.cookie, { source: "alpha", target: "beta", activate: true });
    expect(run).toMatchObject({ status: "FAILED", activated: switched });
    const read = await send(admin.cookie, "GET", `${BASE}/migrations/${run.id}`);
    expect(read.json().migration).toMatchObject({ status: "FAILED", activated: switched });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "storage_migration.finished" },
    });
    expect(audit.metadata).toMatchObject({ activated: switched });
  });

  it("🔴 a worker that died after the switch is taken up again, and it is still told (#356)", async () => {
    const admin = await asAdmin(app);
    await anImage("alpha");
    migration.setMigrationSettleForTests(() => Promise.reject(new Error("the worker died")));
    await expect(
      migrate(admin.cookie, { source: "alpha", target: "beta", activate: true }),
    ).rejects.toThrow("the worker died");
    const { id } = await prisma.storageMigration.findFirstOrThrow();
    migration.setMigrationSettleForTests(async () => undefined);
    await migration.runMigration(id);
    expect(await prisma.storageMigration.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "COMPLETED",
      activated: switched,
    });
  });

  it("one that was not asked to activate says null", async () => {
    const admin = await asAdmin(app);
    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });
    expect(run.activated).toBeNull();
  });
});

describe("POST /admin/storage/migrations/{id}/cancel — M9", () => {
  it("stops before the next row; a finished migration is 409", async () => {
    const admin = await asAdmin(app);
    await anImage("alpha");
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "beta",
    });
    const id = res.json().migration.id as string;

    const cancel = await send(admin.cookie, "POST", `${BASE}/migrations/${id}/cancel`);
    expect(cancel.statusCode).toBe(200);
    // At once, with no worker to see it (#339): nothing had started.
    expect(cancel.json().migration).toMatchObject({ cancelRequested: true, status: "CANCELLED" });
    expect(cancel.json().migration.finishedAt).not.toBeNull();
    expect(
      await prisma.auditLog.count({
        where: { action: "storage_migration.finished", targetId: id },
      }),
    ).toBe(1);
    // The job it had queued finds nothing to do.
    await migration.runMigration(id);
    expect((await prisma.storageMigration.findUniqueOrThrow({ where: { id } })).status).toBe(
      "CANCELLED",
    );
    expect(await prisma.asset.count({ where: { storageTarget: "alpha" } })).toBe(1);

    const again = await send(admin.cookie, "POST", `${BASE}/migrations/${id}/cancel`);
    expectError(again, 409);
    expect(again.json().error.key).toBe("storage.migration_not_running");
    expectError(await send(admin.cookie, "POST", `${BASE}/migrations/nope/cancel`), 404);
  });

  it("🔴 a cancel that arrives mid-run stops before the next row", async () => {
    const admin = await asAdmin(app);
    const first = await anImage("alpha");
    const second = await anImage("alpha");
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "beta",
    });
    const id = res.json().migration.id as string;
    migration.setBetweenCopyAndFlipForTests(async (_table, row) => {
      if (row.id === first.id) {
        expect(
          (await send(admin.cookie, "POST", `${BASE}/migrations/${id}/cancel`)).statusCode,
        ).toBe(200);
      }
    });

    await migration.runMigration(id);

    expect((await prisma.storageMigration.findUniqueOrThrow({ where: { id } })).status).toBe(
      "CANCELLED",
    );
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: first.id } })).storageTarget).toBe(
      "beta",
    );
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: second.id } })).storageTarget).toBe(
      "alpha",
    );
  });

  it("🔴 a queued one that was cancelled does not block the next, with no worker (#339)", async () => {
    const admin = await asAdmin(app);
    await anImage("alpha");
    const start = () =>
      send(admin.cookie, "POST", `${BASE}/migrations`, { source: "alpha", target: "beta" });
    const id = (await start()).json().migration.id as string;
    expectError(await start(), 409);
    await send(admin.cookie, "POST", `${BASE}/migrations/${id}/cancel`);
    expect((await start()).statusCode).toBe(202);
  });

  it("🔴 the rows its last batch moved are counted (#339)", async () => {
    const admin = await asAdmin(app);
    const first = await anImage("alpha");
    await anImage("alpha");
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "beta",
    });
    const id = res.json().migration.id as string;
    migration.setBetweenCopyAndFlipForTests(async (_table, row) => {
      if (row.id !== first.id) return;
      const asked = await send(admin.cookie, "POST", `${BASE}/migrations/${id}/cancel`);
      // Running: it stops at the next row, and says so.
      expect(asked.json().migration).toMatchObject({ cancelRequested: true, status: "RUNNING" });
    });
    await migration.runMigration(id);
    const ended = await prisma.storageMigration.findUniqueOrThrow({ where: { id } });
    expect(ended).toMatchObject({ status: "CANCELLED", rowsMoved: 1, objectsCopied: 3 });
    expect(ended.bytesCopied).toBeGreaterThan(0n);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "storage_migration.finished", targetId: id },
    });
    expect(audit.metadata).toMatchObject({ rowsMoved: 1, objectsCopied: 3 });
  });

  it("is 409 once finished, and 404 for an unknown migration", async () => {
    const admin = await asAdmin(app);
    const run = await migrate(admin.cookie, { source: "alpha", target: "beta", dryRun: true });
    const again = await send(admin.cookie, "POST", `${BASE}/migrations/${run.id}/cancel`);
    expectError(again, 409);
    expect(again.json().error.key).toBe("storage.migration_not_running");
    expectError(await send(admin.cookie, "POST", `${BASE}/migrations/nope/cancel`), 404);
  });
});

describe("GET /admin/storage/migrations — the list and one migration", () => {
  it("lists newest first by cursor, and reads one with its progress", async () => {
    const admin = await asAdmin(app);
    const run = await migrate(admin.cookie, { source: "alpha", target: "beta", dryRun: true });
    await migrate(admin.cookie, { source: "beta", target: "alpha", dryRun: true });

    const page = await send(admin.cookie, "GET", `${BASE}/migrations?limit=1`);
    expect(page.statusCode).toBe(200);
    expect(page.json().items).toHaveLength(1);
    expect(page.json().items[0].source).toBe("beta");
    const next = await send(
      admin.cookie,
      "GET",
      `${BASE}/migrations?limit=1&cursor=${encodeURIComponent(page.json().nextCursor)}`,
    );
    expect(next.json().items[0].id).toBe(run.id);
  });
});

describe("GET /admin/storage/migrations/{id} — one migration", () => {
  it("reads one with its progress, and the status read shows the latest", async () => {
    const admin = await asAdmin(app);
    const run = await migrate(admin.cookie, { source: "alpha", target: "beta", dryRun: true });
    await migrate(admin.cookie, { source: "beta", target: "alpha", dryRun: true });

    const one = await send(admin.cookie, "GET", `${BASE}/migrations/${run.id}`);
    expect(one.statusCode).toBe(200);
    expect(one.json().migration).toMatchObject({ id: run.id, dryRun: true, bytesCopied: "0" });
    expectError(await send(admin.cookie, "GET", `${BASE}/migrations/nope`), 404);

    const status = await send(admin.cookie, "GET", `${BASE}/status`);
    expect(status.json().migration.source).toBe("beta");
  });
});

describe("POST /admin/storage/migrations/{id}/delete-source — M10", () => {
  it("🔴 is refused until the migration completed and nothing points at the source", async () => {
    const admin = await asAdmin(app);
    await anImage("alpha");
    const dry = await migrate(admin.cookie, { source: "alpha", target: "beta", dryRun: true });
    const refusedDry = await send(
      admin.cookie,
      "POST",
      `${BASE}/migrations/${dry.id}/delete-source`,
    );
    expectError(refusedDry, 409);
    expect(refusedDry.json().error.key).toBe("storage.migration_not_completed");
    // It says why, in the reader's words, not as the code spells the status (#221).
    expect(refusedDry.json().error.message).toMatch(/This one is a dry run\.$/);

    // alpha is still the active location.
    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });
    const inUse = await send(admin.cookie, "POST", `${BASE}/migrations/${run.id}/delete-source`);
    expectError(inUse, 409);
    expect(inUse.json().error.key).toBe("storage.source_in_use");
    expect(store("alpha").objects.size).toBe(3);
  });

  it("answers 404 for an unknown migration (#178)", async () => {
    const admin = await asAdmin(app);
    const res = await send(admin.cookie, "POST", `${BASE}/migrations/nowhere/delete-source`);
    expectError(res, 404);
    expect(res.json().error.key).toBe("storage.migration_not_found");
  });

  it("🔴 removes only keys no row at the source names, and that the target holds", async () => {
    const admin = await asAdmin(app);
    await prisma.storageConfig.update({
      where: { id: "instance" },
      data: { activeLocation: "beta" },
    });
    const moved = await anImage("alpha");
    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });
    // A row written to the source afterwards shares the moved asset's original.
    const twin = await anImage("alpha");
    await prisma.asset.update({ where: { id: twin.id }, data: { storageKey: moved.storageKey } });
    // One of its own objects is gone, so the clearing's sync of late rows (#178) cannot move it:
    // it stays at the source, naming the shared original there.
    store("alpha").objects.delete(`media/${sequence}-full.webp`);
    // And one object of the moved asset went missing at the target.
    store("beta").objects.delete(`media/${sequence - 1}-thumb.webp`);
    const capability = await asAdminWithCapability(app, ["storage:status", "storage:configure"]);
    expectError(
      await send(capability.cookie, "POST", `${BASE}/migrations/${run.id}/delete-source`),
      403,
    );

    const res = await send(admin.cookie, "POST", `${BASE}/migrations/${run.id}/delete-source`);
    expect(res.statusCode, res.body).toBe(202);
    expect(vi.mocked(enqueueStorageMigration)).toHaveBeenLastCalledWith("delete-source", run.id);
    await migration.runSourceDeletion(run.id);

    expect(store("alpha").objects.has(moved.storageKey)).toBe(true); // the twin names it
    expect(store("alpha").objects.has(`media/${sequence - 1}-thumb.webp`)).toBe(true); // not at the target
    expect(store("alpha").objects.has(`media/${sequence - 1}-full.webp`)).toBe(false);
    const done = await prisma.storageMigration.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.sourceObjectsDeleted).toBe(1);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "storage_migration.source_deleted", targetId: run.id },
    });
    expect(audit?.metadata).toMatchObject({ deleted: 1, kept: 2 });
    const again = await send(admin.cookie, "POST", `${BASE}/migrations/${run.id}/delete-source`);
    expectError(again, 409);
    expect(again.json().error.key).toBe("storage.source_deletion_requested");
  });
});

describe("PUT /admin/storage/fallback — M11, the window", () => {
  it("🔴 sets a configured location other than the active one; audited; in the status", async () => {
    const admin = await asAdmin(app);
    expectError(await send(admin.cookie, "PUT", `${BASE}/fallback`, { location: "nowhere" }), 404);
    const active = await send(admin.cookie, "PUT", `${BASE}/fallback`, { location: "alpha" });
    expectError(active, 409);
    expect(active.json().error.key).toBe("storage.window_location_invalid");

    const res = await send(admin.cookie, "PUT", `${BASE}/fallback`, { location: "beta" });
    expect(res.statusCode).toBe(200);
    expect(res.json().fallbackLocation).toBe("beta");
    expect(storageRuntime().fallbackLocation).toBe("beta");
    const audit = await prisma.auditLog.findFirst({ where: { action: "storage.fallback_set" } });
    expect(audit?.metadata).toMatchObject({ from: null, to: "beta" });

    const off = await send(admin.cookie, "PUT", `${BASE}/fallback`, { location: null });
    expect(off.json().fallbackLocation).toBeNull();
    // The change is audited from what it was, so turning it off names the location it left.
    const audits = await prisma.auditLog.findMany({
      where: { action: "storage.fallback_set" },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.map((a) => a.metadata)).toEqual([
      expect.objectContaining({ from: null, to: "beta" }),
      expect.objectContaining({ from: "beta", to: null }),
    ]);
    const stored = await prisma.storageConfig.findUniqueOrThrow({ where: { id: "instance" } });
    expect(stored.fallbackLocation).toBeNull();
  });
});

describe("PUT /admin/storage/mirror — M11, the window", () => {
  it("🔴 refuses a public location; sets a private one; audited", async () => {
    const admin = await asAdmin(app);
    target("open", true);
    const open = await send(admin.cookie, "PUT", `${BASE}/mirror`, { location: "open" });
    expectError(open, 409);
    expect(open.json().error.key).toBe("storage.mirror_public");

    const res = await send(admin.cookie, "PUT", `${BASE}/mirror`, { location: "beta" });
    expect(res.statusCode).toBe(200);
    expect(res.json().mirrorLocation).toBe("beta");
    expect(storageRuntime().mirrorLocation).toBe("beta");
    expect(await prisma.auditLog.count({ where: { action: "storage.mirror_set" } })).toBe(1);
  });
});

describe("PUT /admin/storage/mirror — M14, copies outlive the mirror and not the file (#346)", () => {
  const mirrorTo = async (cookie: string, location: string | null) => {
    const res = await send(cookie, "PUT", `${BASE}/mirror`, { location });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { mirrorLocation: string | null; formerMirrors: string[] };
  };

  /** The active location as an upload and a delete use it: through the window, then the left copies. */
  const files = {
    put: (key: string) =>
      withWindow("alpha", store).put({ body: Buffer.from(key), key, contentType: "text/plain" }),
    async delete(key: string) {
      await withWindow("alpha", store).delete(key);
      await removeLeftCopies("alpha", key);
    },
  };

  it("🔴 a file written to a mirror that was switched off is erased from both places", async () => {
    const admin = await asAdmin(app);
    await mirrorTo(admin.cookie, "beta");
    await files.put("media/passport");
    await files.put("media/other");
    expect(store("beta").objects.has("media/passport")).toBe(true);

    expect(await mirrorTo(admin.cookie, null)).toMatchObject({
      mirrorLocation: null,
      formerMirrors: ["beta"],
    });
    await files.delete("media/passport");
    expect(store("alpha").objects.has("media/passport")).toBe(false);
    expect(store("beta").objects.has("media/passport")).toBe(false);
    expect(store("beta").objects.has("media/other")).toBe(true);
  });

  it("🔴 one whose configuration is gone is owed the delete, which waits until it is back", async () => {
    const admin = await asAdmin(app);
    await mirrorTo(admin.cookie, "beta");
    await files.put("media/passport");
    await mirrorTo(admin.cookie, null);
    vi.unstubAllEnvs();
    target("alpha");
    await files.delete("media/passport");
    expect(store("beta").objects.has("media/passport")).toBe(true);
    const later = Date.now() + 2 * 60 * 60 * 1000;
    await migration.reconcileStorageWrites(later);
    expect(await prisma.storageWrite.count({ where: { location: "beta" } })).toBe(1);

    target("beta");
    await migration.reconcileStorageWrites(later);
    expect(store("beta").objects.has("media/passport")).toBe(false);
  });

  it("🔴 one whose configuration is gone is forgotten only when the operator says so", async () => {
    const admin = await asAdmin(app);
    await mirrorTo(admin.cookie, "beta");
    await mirrorTo(admin.cookie, null);
    vi.unstubAllEnvs();
    target("alpha");
    await files.delete("media/passport");
    const remove = (query = "") =>
      app.inject({
        method: "DELETE",
        url: `${BASE}/locations/beta${query}`,
        headers: { cookie: admin.cookie },
      });
    expect(expectError(await remove(), 409).key).toBe("storage.location_keeps_copies");
    expect((await remove("?forgetCopies=true")).statusCode).toBe(204);
    const config = await prisma.storageConfig.findUniqueOrThrow({ where: { id: "instance" } });
    expect(config.formerMirrors).toEqual([]);
    expect(await prisma.storageWrite.count({ where: { location: "beta" } })).toBe(0);
    expect(expectError(await remove("?forgetCopies=true"), 404).key).toBe(
      "storage.location_not_found",
    );
  });

  it("🔴 one that cannot be reached then is tried again by the reconciliation", async () => {
    const admin = await asAdmin(app);
    await mirrorTo(admin.cookie, "beta");
    await files.put("media/late");
    await mirrorTo(admin.cookie, null);
    vi.spyOn(store("beta"), "delete").mockRejectedValueOnce(new Error("unreachable"));
    await files.delete("media/late");
    expect(store("beta").objects.has("media/late")).toBe(true);

    await migration.reconcileStorageWrites(Date.now() + 2 * 60 * 60 * 1000);
    expect(store("beta").objects.has("media/late")).toBe(false);
  });

  it("a file a row there names is kept, and a mirror set again is no former one", async () => {
    const admin = await asAdmin(app);
    await mirrorTo(admin.cookie, "beta");
    await mirrorTo(admin.cookie, null);
    const theirs = await anImage("beta");
    await files.delete(theirs.storageKey);
    expect(store("beta").objects.has(theirs.storageKey)).toBe(true);
    expect((await mirrorTo(admin.cookie, "beta")).formerMirrors).toEqual([]);
  });

  it("🔴 a migration that activates the mirror, or the fallback, switches it off (#356)", async () => {
    const admin = await asAdmin(app);
    await mirrorTo(admin.cookie, "beta");
    await send(admin.cookie, "PUT", `${BASE}/fallback`, { location: "beta" });
    await anImage("alpha");
    const done = await migrate(admin.cookie, { source: "alpha", target: "beta", activate: true });
    expect(done.status).toBe("COMPLETED");
    const config = await prisma.storageConfig.findUniqueOrThrow({ where: { id: "instance" } });
    expect(config).toMatchObject({
      activeLocation: "beta",
      fallbackLocation: null,
      mirrorLocation: null,
    });
  });
});

describe("POST /admin/storage/migrations — M12, what must not be left behind", () => {
  it("🔴 a job that will not run again ends the migration, so a new one can start", async () => {
    const admin = await asAdmin(app);
    const { onStorageMigrationJobFailed } =
      await import("../../../src/lib/queue/workers/storage-migration.worker.js");
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "beta",
    });
    const id = res.json().migration.id as string;
    const job = (attemptsMade: number) => ({
      name: "migrate",
      data: { migrationId: id },
      attemptsMade,
      opts: { attempts: 3 },
    });

    await onStorageMigrationJobFailed(job(1), new Error("boom"));
    expect((await prisma.storageMigration.findUniqueOrThrow({ where: { id } })).status).toBe(
      "QUEUED",
    );
    await onStorageMigrationJobFailed(job(3), new Error("boom"));
    const ended = await prisma.storageMigration.findUniqueOrThrow({ where: { id } });
    expect(ended).toMatchObject({ status: "FAILED" });
    expect(ended.lastError).toMatch(/boom/);
    expect(
      (await send(admin.cookie, "POST", `${BASE}/migrations`, { source: "alpha", target: "beta" }))
        .statusCode,
    ).toBe(202);
  });

  it("🔴 rows still being written after the last pass end it FAILED, and it does not activate", async () => {
    const admin = await asAdmin(app);
    await anImage("alpha");
    migration.setBetweenCopyAndFlipForTests(async () => {
      await anImage("alpha");
    });

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta", activate: true });

    expect(run.status).toBe("FAILED");
    expect(run.lastError).toMatch(/still being written/);
    expect(
      (await prisma.storageConfig.findUniqueOrThrow({ where: { id: "instance" } })).activeLocation,
    ).toBe("alpha");
  });

  it("🔴 activation is refused away from a location that is not the active one", async () => {
    const admin = await asAdmin(app);
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "beta",
      target: "alpha",
      activate: true,
    });
    expectError(res, 409);
    expect(res.json().error.key).toBe("storage.migration_activate_not_active");
  });

  it("🔴 activation is refused where private files would follow it to a public location", async () => {
    const admin = await asAdmin(app);
    target("open", true);
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "open",
      activate: true,
    });
    expectError(res, 409);
    expect(res.json().error.key).toBe("storage.migration_activate_public");
  });

  it("🔴 moves everything but does not activate when the active location changed meanwhile", async () => {
    const admin = await asAdmin(app);
    const asset = await anImage("alpha");
    const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "beta",
      activate: true,
    });
    await prisma.storageConfig.update({
      where: { id: "instance" },
      data: { activeLocation: "local" },
    });
    await migration.runMigration(res.json().migration.id);
    const run = await prisma.storageMigration.findUniqueOrThrow({
      where: { id: res.json().migration.id },
    });
    expect(run.status).toBe("FAILED");
    expect(run.lastError).toMatch(/did not activate/);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } })).storageTarget).toBe(
      "beta",
    );
    expect(
      (await prisma.storageConfig.findUniqueOrThrow({ where: { id: "instance" } })).activeLocation,
    ).toBe("local");
  });

  it("🔴 leaves a grant a browser may still be posting to; moves one that ended", async () => {
    const admin = await asAdmin(app);
    const org = await prisma.organization.findFirstOrThrow();
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    const grant = (storageKey: string, expiresAt: Date) =>
      prisma.uploadGrant.create({
        data: {
          organizationId: org.id,
          uploadPolicyId: policy.id,
          storageKey,
          storageTarget: "alpha",
          declaredMimeType: "image/png",
          declaredSizeBytes: 4,
          originalName: "a.png",
          status: "PENDING",
          expiresAt,
        },
      });
    const live = await grant("staging/live.png", new Date(Date.now() + 600_000));
    const ended = await grant("staging/ended.png", new Date(Date.now() - 1_000));

    await migrate(admin.cookie, { source: "alpha", target: "beta" });

    expect(
      (await prisma.uploadGrant.findUniqueOrThrow({ where: { id: live.id } })).storageTarget,
    ).toBe("alpha");
    expect(
      (await prisma.uploadGrant.findUniqueOrThrow({ where: { id: ended.id } })).storageTarget,
    ).toBe("beta");
  });

  it("🔴 is refused while rows record no location, and so is clearing a source", async () => {
    const admin = await asAdmin(app);
    const done = await migrate(admin.cookie, { source: "alpha", target: "beta" });
    await prisma.storageConfig.update({
      where: { id: "instance" },
      data: { activeLocation: "beta" },
    });
    await anImage("alpha");
    await prisma.$executeRawUnsafe(`UPDATE assets SET storage_target = NULL`);

    const start = await send(admin.cookie, "POST", `${BASE}/migrations`, {
      source: "alpha",
      target: "beta",
    });
    expectError(start, 409);
    expect(start.json().error.key).toBe("storage.migration_unrecorded");
    const clear = await send(admin.cookie, "POST", `${BASE}/migrations/${done.id}/delete-source`);
    expectError(clear, 409);
    expect(clear.json().error.key).toBe("storage.migration_unrecorded");
  });

  it("🔴 refuses to start when a table records a location the migration cannot move", async () => {
    const admin = await asAdmin(app);
    await prisma.$executeRawUnsafe(
      `CREATE TABLE "zz_unknown_objects" (id text, storage_target text)`,
    );
    try {
      const res = await send(admin.cookie, "POST", `${BASE}/migrations`, {
        source: "alpha",
        target: "beta",
      });
      expectError(res, 409);
      expect(res.json().error.key).toBe("storage.migration_unknown_table");
    } finally {
      await prisma.$executeRawUnsafe(`DROP TABLE "zz_unknown_objects"`);
    }
  });

  it("🔴 clears the source of a migration that ended FAILED, keeping what its failed rows name", async () => {
    const admin = await asAdmin(app);
    await prisma.storageConfig.update({
      where: { id: "instance" },
      data: { activeLocation: "beta" },
    });
    const moved = await anImage("alpha");
    const stuck = await anImage("alpha");
    store("beta").objects.set(stuck.storageKey, Buffer.from("different"));

    const run = await migrate(admin.cookie, { source: "alpha", target: "beta" });
    expect(run.status).toBe("FAILED");
    const siblings = await prisma.storageMigrationItem.findMany({
      where: { migrationId: run.id, rowId: stuck.id },
    });
    expect(siblings.every((item) => item.status === "FAILED")).toBe(true);

    expect(
      (await send(admin.cookie, "POST", `${BASE}/migrations/${run.id}/delete-source`)).statusCode,
    ).toBe(202);
    await migration.runSourceDeletion(run.id);
    expect(store("alpha").objects.has(moved.storageKey)).toBe(false);
    expect(store("alpha").objects.has(stuck.storageKey)).toBe(true);
  });
});

describe("POST /admin/storage/migrations — M13, writers that resolved the location before a move", () => {
  it("🔴 a focal point set while its asset moves is cut again where the asset moved to", async () => {
    const admin = await asAdmin(app);
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const { acceptUpload } = await import("../../../src/services/media/media.service.js");
    const { ROOT_ORGANIZATION_ID } =
      await import("../../../src/services/organization/constants.js");
    await prisma.uploadPolicy.create({
      data: {
        key: "focal_move",
        name: "Focal",
        maxBytes: 10_000_000,
        allowedKinds: ["IMAGE"],
        allowedMimeTypes: ["image/png"],
        renditionSet: { square: { width: 200, height: 200 } },
      },
    });
    const source = fileURLToPath(new URL("../../fixtures/media/focal-source.png", import.meta.url));
    const asset = await acceptUpload({
      organizationId: ROOT_ORGANIZATION_ID,
      body: await readFile(source),
      contentType: "image/png",
      originalName: "subject.png",
      policyKey: "focal_move",
    });
    const from = store(asset.storageTarget ?? "local");
    const honest = from.put.bind(from);
    let moved = false;
    // Rendezvous: the first crop written at the old location is when a migration's flip lands.
    from.put = async (input) => {
      const key = await honest(input);
      if (!moved) {
        moved = true;
        store("beta").objects.set(asset.storageKey, from.objects.get(asset.storageKey)!);
        await prisma.asset.update({ where: { id: asset.id }, data: { storageTarget: "beta" } });
      }
      return key;
    };

    const res = await send(admin.cookie, "PUT", `/admin/media/${asset.id}/focal-point`, {
      focalPoint: { x: 0.1, y: 0.9 },
    });

    expect(res.statusCode, res.body).toBe(200);
    const row = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(row.storageTarget).toBe("beta");
    expect([Number(row.focalX), Number(row.focalY)]).toEqual([0.1, 0.9]);
    const square = (row.variants as Record<string, { key: string }>).square!.key;
    expect(store("beta").objects.has(square)).toBe(true);
  });

  it("🔴 a regeneration pass over an asset that moves rebuilds its renditions where it moved to", async () => {
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const { acceptUpload } = await import("../../../src/services/media/media.service.js");
    const { regeneratePolicyRenditions } =
      await import("../../../src/services/media/regeneration.service.js");
    const { ROOT_ORGANIZATION_ID } =
      await import("../../../src/services/organization/constants.js");
    const policy = await prisma.uploadPolicy.create({
      data: {
        key: "regen_move",
        name: "Regen",
        maxBytes: 10_000_000,
        allowedKinds: ["IMAGE"],
        allowedMimeTypes: ["image/png"],
        renditionSet: { card: { width: 120 } },
      },
    });
    const source = fileURLToPath(new URL("../../fixtures/media/focal-source.png", import.meta.url));
    const asset = await acceptUpload({
      organizationId: ROOT_ORGANIZATION_ID,
      body: await readFile(source),
      contentType: "image/png",
      originalName: "subject.png",
      policyKey: "regen_move",
    });
    // The policy changes, so the pass has a rendition to build.
    await prisma.uploadPolicy.update({
      where: { id: policy.id },
      data: { renditionSet: { card: { width: 120 }, wide: { width: 160 } } },
    });
    const from = store(asset.storageTarget ?? "local");
    const honest = from.put.bind(from);
    let moved = false;
    from.put = async (input) => {
      const key = await honest(input);
      if (!moved) {
        moved = true;
        for (const [k, v] of from.objects) store("beta").objects.set(k, v);
        await prisma.asset.update({ where: { id: asset.id }, data: { storageTarget: "beta" } });
      }
      return key;
    };

    const counts = await regeneratePolicyRenditions(policy.id);

    expect(counts).toMatchObject({ processed: 1, failed: 0 });
    const row = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(row.storageTarget).toBe("beta");
    const wide = (row.variants as Record<string, { key: string }>).wide!.key;
    expect(store("beta").objects.has(wide)).toBe(true);
  });
});
