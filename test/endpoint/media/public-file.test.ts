import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";
import { memoryStorage } from "../../helpers/storage.js";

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

/**
 * `GET /media/{assetId}` and `/{variant}`, read by a page of another origin,
 * and a record whose file is gone (#192).
 *
 *   PF1. 🔴 a public file says any origin may embed it, on the 200 of the
 *        original and of a rendition, and on the 304.
 *   PF2. 🔴 a private file through its link keeps `same-origin`, and so does a
 *        JSON answer: nothing else was loosened.
 *   PF3. 🔴 a file storage does not hold is 404 with the media key, on the
 *        original, a rendition and a private link, and it carries no year-long
 *        cache header.
 */

const CORP = "cross-origin-resource-policy";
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

async function anAsset(options: { isPrivate?: boolean; stored?: boolean } = {}) {
  const storageKey = `media/${Math.random().toString(36).slice(2)}.png`;
  const thumb = `${storageKey}.thumb.webp`;
  if (options.stored ?? true) {
    const objects = new Map([storageKey, thumb].map((key) => [key, Buffer.from("bytes")] as const));
    stores.set("local", memoryStorage("local", objects));
  }
  return prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey,
      storageTarget: "local",
      mimeType: "image/png",
      sizeBytes: 5,
      originalName: "card.png",
      checksum: `sum-${Math.random()}`,
      isPrivate: options.isPrivate ?? false,
      variants: { thumb: { key: thumb, url: "", width: 5, height: 5 } },
    },
  });
}

const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers });

async function privateLink(id: string): Promise<string> {
  const admin = await asAdmin(app);
  const res = await app.inject({
    method: "POST",
    url: `/admin/media/${id}/private-link`,
    headers: { cookie: admin.cookie },
    payload: {},
  });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return new URL((res.json() as { url: string }).url, "http://localhost").pathname;
}

describe("GET /media/{assetId} — PF1 — a public file is embeddable from any origin", () => {
  it("🔴 on the original, on a rendition and on its 304", async () => {
    const { id } = await anAsset();
    const original = await get(`/media/${id}`);
    expect([original.statusCode, original.headers[CORP]]).toEqual([200, "cross-origin"]);
    const thumb = await get(`/media/${id}/thumb`);
    expect([thumb.statusCode, thumb.headers[CORP]]).toEqual([200, "cross-origin"]);
    const again = await get(`/media/${id}/thumb`, {
      "if-none-match": thumb.headers.etag as string,
    });
    expect([again.statusCode, again.headers[CORP]]).toEqual([304, "cross-origin"]);
  });
});

describe("GET /media/{assetId} — PF2 — nothing else is", () => {
  it("🔴 a private file through its link, and a JSON answer, keep same-origin", async () => {
    const { id } = await anAsset({ isPrivate: true });
    const file = await get(await privateLink(id));
    expect([file.statusCode, file.headers[CORP]]).toEqual([200, "same-origin"]);
    const json = await get("/config/");
    expect([json.statusCode, json.headers[CORP]]).toEqual([200, "same-origin"]);
  });
});

describe("GET /media/{assetId} — PF3 — a file storage does not hold", () => {
  it("🔴 is 404 on the original and on a rendition, and is not cached for a year", async () => {
    const { id } = await anAsset({ stored: false });
    for (const url of [`/media/${id}`, `/media/${id}/thumb`]) {
      const res = await get(url);
      expect(res.statusCode, `${url}: ${res.body}`).toBe(404);
      expect(res.json().error).toMatchObject({ code: "NOT_FOUND", key: "media.media_not_found" });
      expect(res.headers["cache-control"] ?? "").not.toContain("immutable");
    }
  });

  it("🔴 is 404 through a private link", async () => {
    const { id } = await anAsset({ isPrivate: true, stored: false });
    const res = await get(await privateLink(id));
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json().error.key).toBe("media.media_not_found");
  });
});
