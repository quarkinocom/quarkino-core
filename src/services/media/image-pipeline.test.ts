import { Readable } from "node:stream";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { contentKey, extFromMime } from "../../lib/storage/keys.js";
import type { MediaStorage, PutInput } from "../../lib/storage/media-storage.js";
import { IMAGE_VARIANT_WIDTHS, MAX_IMAGE_DIMENSION, processImage } from "./image-pipeline.js";
import { collectStream, grantNotOnThisPath } from "../../../test/helpers/storage.js";

// In-memory storage double — records every put so we can assert what landed.
function fakeStorage() {
  const objects = new Map<string, { contentType: string; body: Buffer }>();
  const storage: MediaStorage = {
    put({ body, contentType, key }: PutInput) {
      const k = key ?? contentKey(body, extFromMime(contentType));
      objects.set(k, { contentType, body });
      return Promise.resolve(k);
    },
    getObject(key: string) {
      const obj = objects.get(key);
      return Promise.resolve({ body: Readable.from(obj?.body ?? Buffer.alloc(0)) });
    },
    delete(key: string) {
      objects.delete(key);
      return Promise.resolve();
    },
    // This fake records the content type beside the bytes, so it keeps its own
    // `putStream` rather than the shared one — the map's value shape is the
    // thing the pipeline's assertions are about.
    async putStream({ body, contentType, key }) {
      objects.set(key, { contentType, body: await collectStream(body) });
      return key;
    },
    publicUrl: (key: string) => `https://cdn.test/${key}`,
    createUploadGrant: grantNotOnThisPath(),
    // Its own, for the same reason as `putStream` above: this fake's map value
    // is `{ contentType, body }`, and the content type is what the pipeline's
    // assertions are about.
    headObject(key: string) {
      const obj = objects.get(key);
      return Promise.resolve(
        obj ? { contentLength: obj.body.length, contentType: obj.contentType } : null,
      );
    },
  };
  return { storage, objects };
}

/** A real, smooth-gradient PNG of the given size — WebP compresses it well. */
async function gradientPng(width: number, height: number): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#c8102e"/><stop offset="1" stop-color="#0b3d91"/>
    </linearGradient></defs>
    <rect width="${width}" height="${height}" fill="url(#g)"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

describe("image pipeline (T3.2)", () => {
  let store: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    store = fakeStorage();
  });

  it("AC1 produces webp and the shipped sizes, all stored, all with dimensions", async () => {
    const png = await gradientPng(2000, 1500);
    const result = await processImage({ body: png, contentType: "image/png" }, store.storage);

    // the original and every variant persisted
    expect(store.objects.has(result.storageKey)).toBe(true);
    const names = Object.keys(result.variants).sort();
    expect(names).toEqual(["card", "full", "large", "medium", "small", "thumb", "webp"]);

    for (const variant of Object.values(result.variants)) {
      expect(store.objects.get(variant.key)?.contentType).toBe("image/webp");
      expect(variant.url).toBe(`https://cdn.test/${variant.key}`);
      expect(variant.width).toBeGreaterThan(0);
      expect(variant.height).toBeGreaterThan(0);
    }
    // recorded intrinsic dimensions
    expect(result.width).toBe(2000);
    expect(result.height).toBe(1500);
  });

  it("AC2 caps variant widths and never upscales, preserving aspect ratio", async () => {
    const png = await gradientPng(1000, 500); // smaller than `full` (1600)
    const { variants } = await processImage({ body: png, contentType: "image/png" }, store.storage);

    expect(variants.thumb!.width).toBe(IMAGE_VARIANT_WIDTHS.thumb);
    expect(variants.card!.width).toBe(IMAGE_VARIANT_WIDTHS.card);
    // `full` (1600) exceeds the 1000px source → clamped to the original width
    expect(variants.full!.width).toBe(1000);
    expect(variants.webp!.width).toBe(1000);
    // aspect ratio preserved (2:1)
    expect(variants.card!.height).toBe(300);
  });

  it("AC3 strips metadata / normalizes orientation (variants carry no EXIF)", async () => {
    const png = await gradientPng(800, 600);
    const { variants } = await processImage({ body: png, contentType: "image/png" }, store.storage);
    const webp = store.objects.get(variants.webp!.key)!;
    const meta = await sharp(webp.body).metadata();
    // no orientation tag survives; sharp reports orientation 1 or undefined
    expect(meta.orientation === undefined || meta.orientation === 1).toBe(true);
    expect(meta.exif).toBeUndefined();
  });

  it("AC4 rejects a disallowed type and an oversize image", async () => {
    await expect(
      processImage({ body: Buffer.from("<svg/>"), contentType: "image/svg+xml" }, store.storage),
    ).rejects.toMatchObject({ code: "MEDIA_UNSUPPORTED" });

    const huge = await gradientPng(MAX_IMAGE_DIMENSION + 10, 10);
    await expect(
      processImage({ body: huge, contentType: "image/png" }, store.storage),
    ).rejects.toMatchObject({ code: "MEDIA_TOO_LARGE" });
  });

  it("AC5 is deterministic — same bytes yield the same variant keys", async () => {
    const png = await gradientPng(1200, 900);
    const a = await processImage({ body: png, contentType: "image/png" }, store.storage);
    const b = await processImage({ body: png, contentType: "image/png" }, store.storage);

    expect(a.storageKey).toBe(b.storageKey);
    expect(Object.fromEntries(Object.entries(a.variants).map(([k, v]) => [k, v.key]))).toEqual(
      Object.fromEntries(Object.entries(b.variants).map(([k, v]) => [k, v.key])),
    );
  });

  it("emits a WebP full-res rendition smaller than the source PNG", async () => {
    const png = await gradientPng(1600, 1200);
    const { variants } = await processImage({ body: png, contentType: "image/png" }, store.storage);
    const webpBytes = store.objects.get(variants.webp!.key)!.body.length;
    expect(webpBytes).toBeLessThan(png.length);
  });
});
