import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";
import { memoryStorage } from "../../helpers/storage.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaRegenerationQueue: { add: vi.fn() },
  mediaScanQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/queue/queues.js")>()),
  ...mockQueues,
}));

const stores = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/lib/storage/s3-storage.js")>();
  return {
    ...real,
    storageForTarget: (name: string | null) => {
      const key = name || real.envBaseLocation();
      if (!stores.has(key)) stores.set(key, memoryStorage(key));
      return stores.get(key) as MediaStorage;
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const sharp = (await import("sharp")).default;

async function tinyPng(): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#c8102e"/></svg>`;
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

/**
 * A private asset answers `url: null`, with `isPrivate: true` (#178, decision 2).
 *
 *   U1. 🔴 a private asset's `url` and every variant's `url` are null on the
 *       wire, and `isPrivate` says why; a public asset keeps its address.
 *   U2. 🔴 a private video's poster answers null too; a public one keeps both.
 *   U3. the list answers the same as the single read.
 *   U4. the editor upload under a private library rule answers null.
 *
 * Asserted on the response, not on the mapper: the serializer strips anything
 * the schema does not model and writes what it does in the schema's type.
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ storageRuntime: false });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  stores.clear();
});

async function anAsset(options: {
  isPrivate: boolean;
  kind?: "IMAGE" | "VIDEO";
  posterAssetId?: string;
}) {
  const storageKey = `media/${Math.random().toString(36).slice(2)}.png`;
  return prisma.asset.create({
    data: {
      kind: options.kind ?? "IMAGE",
      storageKey,
      mimeType: options.kind === "VIDEO" ? "video/mp4" : "image/png",
      sizeBytes: 10,
      originalName: "card.png",
      checksum: `sum-${Math.random()}`,
      storageTarget: "local",
      isPrivate: options.isPrivate,
      variants:
        options.kind === "VIDEO"
          ? {}
          : {
              webp: { key: `${storageKey}.webp`, width: 10, height: 10, format: "webp" },
              thumb: { key: `${storageKey}.thumb.webp`, width: 5, height: 5, format: "webp" },
            },
      ...(options.posterAssetId ? { posterAssetId: options.posterAssetId } : {}),
    },
  });
}

async function read(id: string) {
  const admin = await asAdmin(app);
  const res = await app.inject({
    method: "GET",
    url: `/admin/media/${id}`,
    headers: { cookie: admin.cookie },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().asset;
}

describe("GET /admin/media/{id} — U1, the url of a private asset", () => {
  it("🔴 a private asset answers null for its url and every variant's, with isPrivate", async () => {
    const asset = await read((await anAsset({ isPrivate: true })).id);
    expect(asset.isPrivate).toBe(true);
    expect(asset.url).toBeNull();
    expect(Object.keys(asset.variants).sort()).toEqual(["thumb", "webp"]);
    for (const variant of Object.values(asset.variants) as { url: unknown; width: number }[]) {
      expect(variant.url).toBeNull();
      expect(variant.width).toBeGreaterThan(0);
    }
  });

  it("a public asset keeps its proxied address", async () => {
    const row = await anAsset({ isPrivate: false });
    const asset = await read(row.id);
    expect(asset.isPrivate).toBe(false);
    expect(asset.url).toContain(`http://localhost:4000/media/${row.id}/webp`);
    expect(asset.url).toBe(asset.variants.webp.url);
    expect(asset.variants.thumb.url).toContain(`http://localhost:4000/media/${row.id}/thumb`);
  });
});

describe("GET /admin/media/{id} — U2, a poster", () => {
  // A poster has its video's privacy (a check constraint, #1129), so both go dark together.
  it("🔴 a private video's poster answers null too, renditions included", async () => {
    const poster = await anAsset({ isPrivate: true });
    const video = await anAsset({ isPrivate: true, kind: "VIDEO", posterAssetId: poster.id });
    const asset = await read(video.id);
    expect(asset).toMatchObject({ isPrivate: true, url: null });
    expect(asset.poster).toMatchObject({ id: poster.id, isPrivate: true, url: null });
    expect(asset.poster.variants.webp.url).toBeNull();
  });

  it("a public video's public poster keeps both addresses", async () => {
    const poster = await anAsset({ isPrivate: false });
    const video = await anAsset({ isPrivate: false, kind: "VIDEO", posterAssetId: poster.id });
    const asset = await read(video.id);
    expect(asset.url).toBe(`http://localhost:4000/media/${video.id}`);
    expect(asset.poster).toMatchObject({
      isPrivate: false,
      url: expect.stringContaining(`http://localhost:4000/media/${poster.id}/webp`),
    });
  });
});

describe("GET /admin/media — U3, the list", () => {
  it("answers each asset as the single read does", async () => {
    const hidden = await anAsset({ isPrivate: true });
    const shown = await anAsset({ isPrivate: false });
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/media",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    const byId = new Map(
      (res.json().assets as { id: string; url: unknown; isPrivate: boolean }[]).map((a) => [
        a.id,
        a,
      ]),
    );
    expect(byId.get(hidden.id)).toMatchObject({ isPrivate: true, url: null });
    expect(byId.get(shown.id)).toMatchObject({ isPrivate: false });
    expect(typeof byId.get(shown.id)!.url).toBe("string");
  });
});

describe("POST /admin/media/editor — U4, the editor upload", () => {
  it("🔴 under a private library rule, answers isPrivate and a null url", async () => {
    await prisma.uploadPolicy.update({ where: { key: "default" }, data: { isPrivate: true } });
    const admin = await asAdmin(app);
    const file = multipart("pixel.png", "image/png", await tinyPng());
    const res = await app.inject({
      method: "POST",
      url: "/admin/media/editor",
      headers: { cookie: admin.cookie, ...file.headers },
      payload: file.payload,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ isPrivate: true, url: null });
    const stored = await prisma.asset.findUniqueOrThrow({ where: { id: res.json().assetId } });
    expect(stored.isPrivate).toBe(true);
  });
});
