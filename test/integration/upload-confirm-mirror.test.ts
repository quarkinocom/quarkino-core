import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { memoryStorage } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { confirmUploadGrant, issueUploadGrant } =
  await import("../../src/services/media/upload-grant.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { resetMediaStorage, setStorageRuntime, withWindow } =
  await import("../../src/lib/storage/s3-storage.js");

/**
 * A direct upload confirmed while a mirror is set (#178, owed by #158 B).
 *
 * The browser writes the staging object to the location alone: it posts to a
 * grant, never through the API, so the mirror never sees it. The confirm then
 * reads it there, writes the asset's objects through the location's window,
 * and removes the staging object. So the mirror must hold every object the
 * asset names, and nothing of the staging upload.
 *
 *   C1. 🔴 every object the confirmed asset names is at the mirror too, with
 *       the location's bytes.
 *   C2. the staging object is at neither once the confirm removed it.
 */

type Store = ReturnType<typeof memoryStorage>;
let stores: Map<string, Store>;
const store = (name: string): Store => {
  if (!stores.has(name)) stores.set(name, memoryStorage(name));
  return stores.get(name)!;
};
/** The location's driver mints grants like a bucket does; the mirror's never needs to. */
const driverOf = (name: string): MediaStorage => ({
  ...store(name),
  createUploadGrant: ({ key, expiresInSeconds }) =>
    Promise.resolve({
      url: `https://${name}.storage.test/bucket`,
      fields: { key },
      key,
      expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
    }),
});

let actor: { id: string; organizationId: string };
beforeEach(async () => {
  await resetDatabase();
  resetMediaStorage();
  stores = new Map();
  const user = await prisma.user.create({ data: { email: `mirror-${Date.now()}@example.test` } });
  actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID };
});
afterEach(() => resetMediaStorage());

describe("a direct upload confirmed through the mirror", () => {
  it("🔴 C1/C2 puts every object of the asset at the mirror, and no staging object", async () => {
    setStorageRuntime({ mirrorLocation: "copy" });
    const storage = withWindow("main", driverOf);
    const bytes = await sharp({
      create: { width: 64, height: 48, channels: 3, background: { r: 30, g: 90, b: 200 } },
    })
      .png()
      .toBuffer();

    const issued = await issueUploadGrant(
      actor,
      {
        policyKey: "default",
        originalName: "hero.png",
        contentType: "image/png",
        sizeBytes: bytes.length,
      },
      storage,
    );
    // The browser posts the bytes to the location's bucket, not through the API.
    store("main").objects.set(issued.row.storageKey, bytes);
    expect(store("copy").objects.has(issued.row.storageKey)).toBe(false);

    await confirmUploadGrant(actor, issued.row.id, storage);
    const grant = await prisma.uploadGrant.findUniqueOrThrow({ where: { id: issued.row.id } });
    expect(grant.status).toBe("CONFIRMED");
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: grant.assetId! } });
    const variants = asset.variants as Record<string, { key: string }>;
    const keys = [asset.storageKey, ...Object.values(variants).map((v) => v.key)];
    expect(Object.keys(variants).length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(store("main").objects.has(key), `${key} at the location`).toBe(true);
      expect(
        store("copy").objects.get(key)?.equals(store("main").objects.get(key)!),
        `${key} at the mirror`,
      ).toBe(true);
    }

    expect(store("main").objects.has(issued.row.storageKey)).toBe(false);
    expect(store("copy").objects.has(issued.row.storageKey)).toBe(false);
  });
});
