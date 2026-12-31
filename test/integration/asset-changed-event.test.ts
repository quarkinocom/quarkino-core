import { Readable } from "node:stream";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { acceptUpload, deleteMedia, setFocalPoint, updateMediaMetadata } =
  await import("../../src/services/media/media.service.js");
const { runRegenerationJob } = await import("../../src/services/media/regeneration.service.js");

await composeFirstParty();

/**
 * `kernel.asset.changed` and `kernel.assets.rebuilt`: a storefront that keeps
 * rendered pages is told that a picture on them moved. One event for one file an
 * operator changed, one for a whole rebuild, and nothing about a private file.
 */

const stated = () =>
  prisma.domainEventOutbox
    .findMany({
      where: { eventKey: { startsWith: "kernel.asset" } },
      orderBy: { occurredAt: "asc" },
    })
    .then((rows) => rows.map((row) => ({ key: row.eventKey, ...(row.payload as object) })));

function memoryStorage(): MediaStorage {
  const objects = new Map<string, Buffer>();
  return {
    put: async ({ body, key }: { body: Buffer; key?: string }) => {
      const at = key ?? `media/${objects.size}-${body.length}.png`;
      objects.set(at, body);
      return at;
    },
    getObject: async (key: string) => {
      const body = objects.get(key);
      if (!body) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      return { body: Readable.from(body), contentType: "image/png" };
    },
    headObject: async (key: string) => (objects.has(key) ? {} : null),
    delete: async (key: string) => void objects.delete(key),
    publicUrl: (key: string) => `/media/${key}`,
  } as unknown as MediaStorage;
}

let storage: MediaStorage;
let n = 0;

async function aPolicy(isPrivate = false) {
  return prisma.uploadPolicy.create({
    data: {
      key: `event_test_${++n}`,
      name: "Events",
      maxBytes: 10_000_000,
      allowedKinds: ["IMAGE"],
      allowedMimeTypes: ["image/png"],
      isPrivate,
      renditionSet: { thumb: { width: 40 } },
    },
  });
}

async function aPicture(policyKey: string) {
  const body = await sharp({
    create: { width: 100 + ++n, height: 80, channels: 3, background: "#eee" },
  })
    .png()
    .toBuffer();
  return acceptUpload(
    {
      organizationId: ROOT_ORGANIZATION_ID,
      body,
      contentType: "image/png",
      originalName: "secret-name.png",
      policyKey,
    },
    storage,
  );
}

beforeEach(async () => {
  await resetDatabase();
  storage = memoryStorage();
});

describe("kernel.asset.changed", () => {
  it("🔴 is stated for the words, the focal point and the deletion of a public file, without its name", async () => {
    const { id } = await aPicture((await aPolicy()).key);
    expect(await stated(), "a new file is on no page yet").toEqual([]);

    await updateMediaMetadata(id, ROOT_ORGANIZATION_ID, { title: { en: "Walnuts" } });
    await setFocalPoint(id, { x: 0.2, y: 0.3 }, storage);
    await deleteMedia(id, storage);

    const event = {
      key: "kernel.asset.changed",
      assetId: id,
      organizationId: ROOT_ORGANIZATION_ID,
      kind: "IMAGE",
    };
    expect(await stated()).toEqual([
      { ...event, change: "updated" },
      { ...event, change: "updated" },
      { ...event, change: "deleted" },
    ]);
    expect(JSON.stringify(await stated())).not.toMatch(/secret-name|Walnuts/);
  });

  it("is not stated for a file moved to another folder, even with its unchanged words sent along", async () => {
    const { id } = await aPicture((await aPolicy()).key);
    const title = { en: "Walnuts" };
    await updateMediaMetadata(id, ROOT_ORGANIZATION_ID, { title });
    await prisma.domainEventOutbox.deleteMany();

    await updateMediaMetadata(id, ROOT_ORGANIZATION_ID, { title, folder: "nuts" });
    expect((await prisma.asset.findUniqueOrThrow({ where: { id } })).folder).toBe("nuts");
    expect(await stated()).toEqual([]);
  });

  it("🔒 is not stated for a private file", async () => {
    const { id } = await aPicture((await aPolicy()).key);
    await prisma.asset.update({ where: { id }, data: { isPrivate: true } });
    await updateMediaMetadata(id, ROOT_ORGANIZATION_ID, { title: { en: "Passport" } });
    await deleteMedia(id, storage);
    expect(await stated()).toEqual([]);
  });
});

describe("kernel.assets.rebuilt", () => {
  const widen = (id: string) =>
    prisma.uploadPolicy.update({
      where: { id },
      data: { renditionSet: { thumb: { width: 40 }, wide: { width: 60 } } },
    });

  it("🔴 is stated once for a whole pass, and not for one that made nothing", async () => {
    const policy = await aPolicy();
    for (let i = 0; i < 3; i += 1) await aPicture(policy.key);
    await runRegenerationJob({ policyId: policy.id }, storage);
    expect(await stated(), "every size was right already").toEqual([]);

    await widen(policy.id);
    expect(await runRegenerationJob({ policyId: policy.id }, storage)).toMatchObject({
      processed: 3,
    });
    expect(await stated()).toEqual([{ key: "kernel.assets.rebuilt", policyKey: policy.key }]);
  });

  it("🔴 is stated by the attempt that ends a pass another one began", async () => {
    const policy = await aPolicy();
    await aPicture(policy.key);
    await runRegenerationJob({ policyId: policy.id }, storage, undefined, { resumed: true });
    expect(await stated()).toEqual([{ key: "kernel.assets.rebuilt", policyKey: policy.key }]);
  });
});
