import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";
import { memoryStorage } from "../../helpers/storage.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

/**
 * One memory store per location, behind the real write journal: an upload
 * journals each write the way the real path does, and the migration copies
 * through the raw stores.
 */
const stores = vi.hoisted(() => ({ byName: new Map<string, unknown>() }));
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/lib/storage/s3-storage.js")>();
  const of = (name: string | null) => {
    const key = name || real.envBaseLocation();
    if (!stores.byName.has(key)) stores.byName.set(key, memoryStorage(key));
    return stores.byName.get(key) as MediaStorage;
  };
  return {
    ...real,
    storageForTarget: (name: string | null) =>
      real.journaled(name || real.envBaseLocation(), of(name)),
    rawStorageFor: of,
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { resetMediaStorage, journaled } = await import("../../../src/lib/storage/s3-storage.js");
const { seedStorageConfig } =
  await import("../../../src/repositories/storage/storage-config.repository.js");
const migration = await import("../../../src/services/storage/storage-migration.service.js");
const { deleteMedia, setBetweenStoreAndRecordForTests } =
  await import("../../../src/services/media/media.service.js");
const sharp = (await import("sharp")).default;

/**
 * A migration that races a writer loses no file (#178, decision 6).
 *
 * Every write is journaled under its key's lock before its bytes move, and
 * every deleter (the source clearing, the hourly reconciliation) decides under
 * the same lock, reading the journal first. Each race below is held at a
 * rendezvous, never a delay.
 *
 *   W1. 🔴 an upload that chose the source before the flip, and writes its row
 *       there after the migration completed: the source clearing keeps its
 *       objects while the write is in flight, then moves the row and clears
 *       the source. Every row ends naming an object that exists.
 *   W2. 🔴 a writer of a key a deleter is deciding waits for it, and its bytes
 *       land after the delete: the object its row names exists.
 *   W3. 🔴 the reconciliation removes what no row names, keeps what a row
 *       names, and leaves to the source clearing a copy left at a location its
 *       row has left; a write still in its grace is not touched.
 *   W4. 🔴 the source copy of a file deleted after its row moved is removed by
 *       the source clearing; it was kept for ever.
 *   W6. 🔴 a file erased after its row moved leaves no copy at the source,
 *       whether or not anybody ever clears it (#339).
 *   W5. 🔴 an upload that reuses an object a deleter removed writes it again.
 */

const BASE = "/admin/storage";
const HOUR = migration.STORAGE_WRITE_GRACE_MS;

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

function target(name: string) {
  const prefix = `MEDIA_TARGET_${name.toUpperCase()}_`;
  vi.stubEnv(`${prefix}ENDPOINT`, "https://objects.example.net");
  vi.stubEnv(`${prefix}REGION`, "eu-1");
  vi.stubEnv(`${prefix}BUCKET`, `${name}-bucket`);
  vi.stubEnv(`${prefix}ACCESS_KEY_ID`, "id");
  vi.stubEnv(`${prefix}SECRET_ACCESS_KEY`, "secret");
  vi.stubEnv(`${prefix}PUBLIC`, "false");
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
  migration.setBetweenCopyAndFlipForTests(null);
  migration.setWhileDecidingDeletionForTests(null);
  migration.setMigrationSettleForTests(async () => undefined);
  setBetweenStoreAndRecordForTests(null);
  target("alpha");
  target("beta");
  await seedStorageConfig("alpha");
  const { loadStorageRuntime } =
    await import("../../../src/services/storage/storage-runtime.service.js");
  await loadStorageRuntime();
});

/** A point a test waits at, and the release that lets the held side go on. */
function rendezvous() {
  let reached!: () => void;
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  return { arrived, released, reached, release };
}

async function png(seed: number): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#${(0x100000 + seed).toString(16).slice(-6)}"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----boundary" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, buffer, tail]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

function upload(cookie: string, bytes: Buffer) {
  const file = multipart("photo.png", "image/png", bytes);
  return app.inject({
    method: "POST",
    url: "/admin/media",
    headers: { cookie, ...file.headers },
    payload: file.payload,
  });
}

function keysOf(asset: { storageKey: string; variants: unknown }): string[] {
  const variants = (asset.variants ?? {}) as Record<string, { key: string }>;
  return [asset.storageKey, ...Object.values(variants).map((v) => v.key)];
}

/** Ask for an activating migration and run its job here. */
async function migrateAlphaToBeta(cookie: string) {
  const res = await app.inject({
    method: "POST",
    url: `${BASE}/migrations`,
    headers: { cookie },
    payload: { source: "alpha", target: "beta", activate: true },
  });
  expect(res.statusCode, res.body).toBe(202);
  const id = res.json().migration.id as string;
  await migration.runMigration(id);
  return prisma.storageMigration.findUniqueOrThrow({ where: { id } });
}

async function askToClearTheSource(cookie: string, id: string) {
  const res = await app.inject({
    method: "POST",
    url: `${BASE}/migrations/${id}/delete-source`,
    headers: { cookie },
  });
  expect(res.statusCode, res.body).toBe(202);
}

const itemStatuses = async (migrationId: string, key: string) =>
  (await prisma.storageMigrationItem.findMany({ where: { migrationId, key } })).map(
    (item) => item.status,
  );

let sequence = 0;
/** An image row at a location, its objects stored there. */
async function anImage(location: string) {
  sequence += 1;
  const original = `media/race-${sequence}.png`;
  store(location).objects.set(original, Buffer.from(`original ${sequence}`));
  return prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey: original,
      mimeType: "image/png",
      sizeBytes: 10,
      originalName: "a.png",
      checksum: `race-sum-${sequence}`,
      storageTarget: location,
      variants: {},
    },
  });
}

describe("POST /admin/storage/migrations/{id}/delete-source — W1, an upload racing the migration", () => {
  it("🔴 keeps the late upload's objects while it is in flight, then syncs and clears it", async () => {
    const admin = await asAdmin(app);
    const held = rendezvous();
    setBetweenStoreAndRecordForTests(async () => {
      held.reached();
      await held.released;
    });
    // The upload chose `alpha`, the active location, and stored its bytes there.
    const pending = upload(admin.cookie, await png(1));
    await held.arrived;
    setBetweenStoreAndRecordForTests(null);

    // Meanwhile the migration runs to the end, and the source clearing is asked for.
    const run = await migrateAlphaToBeta(admin.cookie);
    expect(run.status).toBe("COMPLETED");
    await askToClearTheSource(admin.cookie, run.id);
    await migration.runSourceDeletion(run.id);
    const waiting = await prisma.storageMigration.findUniqueOrThrow({ where: { id: run.id } });
    expect(waiting.sourceDeletedAt, "a write in flight holds the clearing open").toBeNull();

    // The upload writes its row, at the source, after the migration completed.
    held.release();
    const res = await pending;
    expect(res.statusCode, res.body).toBe(201);
    const late = await prisma.asset.findUniqueOrThrow({ where: { id: res.json().asset.id } });
    expect(late.storageTarget).toBe("alpha");
    for (const key of keysOf(late)) expect(store("alpha").objects.has(key), key).toBe(true);

    // Past the grace, the reconciliation finishes the clearing: the row moves, then the source goes.
    const report = await migration.reconcileStorageWrites(Date.now() + HOUR + 60_000);
    expect(report.clearingsResumed).toBe(1);
    const moved = await prisma.asset.findUniqueOrThrow({ where: { id: late.id } });
    expect(moved.storageTarget).toBe("beta");
    for (const key of keysOf(moved)) {
      expect(store("beta").objects.has(key), `${key} at beta`).toBe(true);
      expect(store("alpha").objects.has(key), `${key} cleared at alpha`).toBe(false);
    }
    const done = await prisma.storageMigration.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.sourceDeletedAt).not.toBeNull();
    expect(await prisma.storageWrite.count({ where: { location: "alpha" } })).toBe(0);
  });
});

/** Whether a database session is waiting on an advisory lock (polled, bounded). */
async function untilAWriterWaitsOnTheLock(): Promise<boolean> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE wait_event_type = 'Lock' AND wait_event = 'advisory' AND datname = current_database()`;
    if (row!.n > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

describe("POST /admin/storage/migrations/{id}/delete-source — W2, a writer and a deleter of one key", () => {
  it("🔴 the writer waits for the deleter, so the object its row names exists", async () => {
    const admin = await asAdmin(app);
    const image = await anImage("alpha");
    const run = await migrateAlphaToBeta(admin.cookie);
    expect(run.status).toBe("COMPLETED");
    await askToClearTheSource(admin.cookie, run.id);

    // While the clearing decides the moved file's key, a writer puts the same bytes at alpha.
    let writer: Promise<void> | null = null;
    let waited = false;
    migration.setWhileDecidingDeletionForTests(async (_location, key) => {
      if (key !== image.storageKey || writer) return;
      writer = (async () => {
        await journaled("alpha", store("alpha")).put({
          body: Buffer.from("original again"),
          key,
          contentType: "image/png",
        });
        await prisma.asset.create({
          data: {
            kind: "IMAGE",
            storageKey: key,
            mimeType: "image/png",
            sizeBytes: 14,
            originalName: "again.png",
            checksum: "race-again",
            storageTarget: "alpha",
            variants: {},
          },
        });
      })();
      waited = await untilAWriterWaitsOnTheLock();
    });
    await migration.runSourceDeletion(run.id);
    await writer;
    expect(store("alpha").objects.has(image.storageKey), "the row's object exists").toBe(true);
    expect(waited, "the writer waited on the key's lock").toBe(true);
    const named = await prisma.asset.findFirstOrThrow({
      where: { storageKey: image.storageKey, storageTarget: "alpha" },
    });
    expect(named.checksum).toBe("race-again");
  });
});

describe("POST /admin/storage/migrations/{id}/delete-source — W3, the reconciliation", () => {
  async function journaledAt(location: string, key: string, at: Date) {
    await journaled(location, store(location)).put({
      body: Buffer.from(key),
      key,
      contentType: "text/plain",
    });
    await prisma.storageWrite.update({
      where: { location_key: { location, key } },
      data: { createdAt: at },
    });
  }

  it("🔴 removes an object no row names, keeps one a row names, and spares a young write", async () => {
    const old = new Date(Date.now() - HOUR - 60_000);
    await journaledAt("alpha", "media/orphan.bin", old);
    await journaledAt("alpha", "media/young.bin", new Date());
    const named = await anImage("alpha");
    await journaledAt("alpha", named.storageKey, old);

    const report = await migration.reconcileStorageWrites();
    expect(report).toMatchObject({ removed: 1, synced: 1, leftBehind: 0 });
    expect(store("alpha").objects.has("media/orphan.bin")).toBe(false);
    expect(store("alpha").objects.has("media/young.bin")).toBe(true);
    expect(store("alpha").objects.has(named.storageKey)).toBe(true);
    const left = await prisma.storageWrite.findMany({ select: { key: true } });
    expect(left.map((row) => row.key)).toEqual(["media/young.bin"]);
  });

  it("🔴 leaves to the source clearing a copy left at a location its row has left", async () => {
    const admin = await asAdmin(app);
    const image = await anImage("alpha");
    const run = await migrateAlphaToBeta(admin.cookie);
    // A regeneration's first cut, written at alpha after its row moved to beta, and redone there.
    const firstCut = "media/race-first-cut.webp";
    await journaledAt("alpha", firstCut, new Date(Date.now() - HOUR - 60_000));
    store("beta").objects.set(firstCut, Buffer.from("redone"));
    await prisma.asset.update({
      where: { id: image.id },
      data: { variants: { thumb: { key: firstCut, width: 1, height: 1, format: "webp" } } },
    });

    const report = await migration.reconcileStorageWrites();
    expect(report).toMatchObject({ removed: 0, leftBehind: 1 });
    expect(store("alpha").objects.has(firstCut)).toBe(true);

    await askToClearTheSource(admin.cookie, run.id);
    await migration.runSourceDeletion(run.id);
    expect(store("alpha").objects.has(firstCut)).toBe(false);
    expect(store("beta").objects.has(firstCut)).toBe(true);
    expect(await prisma.storageWrite.count()).toBe(0);
  });

  it("🔴 settles every page, past entries it must leave at a location no longer configured", async () => {
    const oldest = Date.now() - 2 * HOUR;
    // Three entries at a location this instance no longer has, older than everything else.
    for (let i = 0; i < 3; i += 1) {
      await prisma.storageWrite.create({
        data: {
          id: `sw_gone_${i}`,
          location: "gone",
          key: `media/gone-${i}.bin`,
          createdAt: new Date(oldest + i),
        },
      });
    }
    for (let i = 0; i < 3; i += 1) {
      await journaledAt("alpha", `media/orphan-${i}.bin`, new Date(oldest + 1_000 + i));
    }

    // Pages of two: the skipped entries fill the first page and part of the second.
    const report = await migration.reconcileStorageWrites(Date.now(), 2);
    expect(report).toMatchObject({ skipped: 3, removed: 3 });
    for (let i = 0; i < 3; i += 1) {
      expect(store("alpha").objects.has(`media/orphan-${i}.bin`)).toBe(false);
    }
    expect(await prisma.storageWrite.count({ where: { location: "alpha" } })).toBe(0);
  });

  it("does nothing while a row records no location", async () => {
    await journaledAt("alpha", "media/orphan.bin", new Date(Date.now() - HOUR - 60_000));
    const image = await anImage("alpha");
    await prisma.$executeRaw`UPDATE assets SET storage_target = NULL WHERE id = ${image.id}`;
    const report = await migration.reconcileStorageWrites();
    expect(report.removed).toBe(0);
    expect(store("alpha").objects.has("media/orphan.bin")).toBe(true);
  });
});

describe("POST /admin/storage/migrations/{id}/delete-source — W4, a file deleted after its row moved", () => {
  it("🔴 its source copy is removed, since no row names it anywhere", async () => {
    const admin = await asAdmin(app);
    const image = await anImage("alpha");
    const run = await migrateAlphaToBeta(admin.cookie);
    expect(run.status).toBe("COMPLETED");
    await prisma.asset.delete({ where: { id: image.id } });
    store("beta").objects.delete(image.storageKey);

    await askToClearTheSource(admin.cookie, run.id);
    await migration.runSourceDeletion(run.id);
    expect(store("alpha").objects.has(image.storageKey)).toBe(false);
  });

  it("keeps the source copy when the target lost it and a row there still names it", async () => {
    const admin = await asAdmin(app);
    const image = await anImage("alpha");
    const run = await migrateAlphaToBeta(admin.cookie);
    store("beta").objects.delete(image.storageKey);
    await askToClearTheSource(admin.cookie, run.id);
    await migration.runSourceDeletion(run.id);
    expect(store("alpha").objects.has(image.storageKey)).toBe(true);
  });
});

describe("DELETE /admin/media/{id} — W6, a file erased while its library is between two locations (#339)", () => {
  const gone = (asset: Parameters<typeof keysOf>[0]) =>
    ["alpha", "beta"].flatMap((name) =>
      keysOf(asset)
        .filter((key) => store(name).objects.has(key))
        .map((key) => `${name}: ${key}`),
    );

  it("🔴 is at neither location, with nobody asking for the source to be cleared", async () => {
    const admin = await asAdmin(app);
    const image = await anImage("alpha");
    const twin = await anImage("alpha");
    const run = await migrateAlphaToBeta(admin.cookie);
    expect(gone(image), "a move leaves the source's copy").toHaveLength(2);

    await deleteMedia(image.id, undefined, { cause: "erasure" });
    expect(gone(image)).toEqual([]);
    // Its manifest says so, and the other file's source copy is not touched.
    expect(await itemStatuses(run.id, image.storageKey)).toEqual(["SOURCE_DELETED"]);
    expect(gone(twin)).toHaveLength(2);

    await askToClearTheSource(admin.cookie, run.id);
    await migration.runSourceDeletion(run.id);
    expect(gone(twin)).toEqual([`beta: ${twin.storageKey}`]);
  });

  it("🔴 nor at the first location of two moves in a row", async () => {
    const admin = await asAdmin(app);
    target("gamma");
    const image = await anImage("alpha");
    await migrateAlphaToBeta(admin.cookie);
    const second = await app.inject({
      method: "POST",
      url: `${BASE}/migrations`,
      headers: { cookie: admin.cookie },
      payload: { source: "beta", target: "gamma" },
    });
    await migration.runMigration(second.json().migration.id);
    await deleteMedia(image.id, undefined, { cause: "erasure" });
    for (const name of ["alpha", "beta", "gamma"]) {
      expect(store(name).objects.has(image.storageKey), name).toBe(false);
    }
  });

  it("keeps the source's copy while a row there still names it", async () => {
    const admin = await asAdmin(app);
    const image = await anImage("alpha");
    await migrateAlphaToBeta(admin.cookie);
    // The same bytes uploaded to the source again: a row of its own, one object.
    await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: image.storageKey,
        mimeType: "image/png",
        sizeBytes: 10,
        originalName: "b.png",
        checksum: image.checksum,
        storageTarget: "alpha",
        variants: {},
      },
    });
    await deleteMedia(image.id, undefined, { cause: "erasure" });
    expect(gone(image)).toEqual([`alpha: ${image.storageKey}`]);
  });

  it("a source that cannot be reached does not fail the erasure, and its clearing still takes the copy", async () => {
    const admin = await asAdmin(app);
    const image = await anImage("alpha");
    const run = await migrateAlphaToBeta(admin.cookie);
    const alpha = store("alpha");
    const remove = alpha.delete;
    alpha.delete = () => Promise.reject(new Error("unreachable"));
    await deleteMedia(image.id, undefined, { cause: "erasure" });
    alpha.delete = remove;
    expect(gone(image)).toEqual([`alpha: ${image.storageKey}`]);
    expect(await itemStatuses(run.id, image.storageKey)).toEqual(["COPIED"]);
    await askToClearTheSource(admin.cookie, run.id);
    await migration.runSourceDeletion(run.id);
    expect(gone(image)).toEqual([]);
  });
});

describe("POST /admin/media — W5, an upload reusing a stored object", () => {
  it("🔴 writes it again when a deleter removed it after the row that held it moved", async () => {
    const admin = await asAdmin(app);
    const bytes = await png(5);
    const first = await upload(admin.cookie, bytes);
    expect(first.statusCode, first.body).toBe(201);
    const original = await prisma.asset.findUniqueOrThrow({ where: { id: first.json().asset.id } });
    // The same bytes held under another rule, at alpha, whose object a deleter has removed.
    await prisma.asset.update({
      where: { id: original.id },
      data: {
        uploadPolicyId: (
          await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "claim_evidence" } })
        ).id,
      },
    });
    store("alpha").objects.delete(original.storageKey);

    const again = await upload(admin.cookie, bytes);
    expect(again.statusCode, again.body).toBe(201);
    const second = await prisma.asset.findUniqueOrThrow({ where: { id: again.json().asset.id } });
    expect(second.id).not.toBe(original.id);
    expect(second.storageKey).toBe(original.storageKey);
    expect(store("alpha").objects.has(second.storageKey)).toBe(true);
    expect(await journalWriteCount("alpha", second.storageKey)).toBe(1);
  });
});

async function journalWriteCount(location: string, key: string) {
  return prisma.storageWrite.count({ where: { location, key } });
}
