import { Readable } from "node:stream";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { MediaStorage, PutInput } from "../../lib/storage/media-storage.js";
import { collectStream, grantNotOnThisPath } from "../../../test/helpers/storage.js";
import { processImage } from "./image-pipeline.js";
import { normalizeRenditionSet } from "./upload-policy.js";
import { variantsMatch } from "./regeneration.service.js";
import { ValidationError } from "../../utils/app-error.js";

function fakeStorage() {
  const objects = new Map<string, { contentType: string; body: Buffer }>();
  const storage: MediaStorage = {
    put({ body, contentType, key }: PutInput) {
      objects.set(key ?? "original", { contentType, body });
      return Promise.resolve(key ?? "original");
    },
    getObject: (key: string) =>
      Promise.resolve({ body: Readable.from(objects.get(key)?.body ?? Buffer.alloc(0)) }),
    delete: (key: string) => {
      objects.delete(key);
      return Promise.resolve();
    },
    async putStream({ body, contentType, key }) {
      objects.set(key, { contentType, body: await collectStream(body) });
      return key;
    },
    publicUrl: (key: string) => `https://cdn.test/${key}`,
    createUploadGrant: grantNotOnThisPath(),
    headObject: () => Promise.resolve(null),
  };
  return { storage, objects };
}

const source = () =>
  sharp({ create: { width: 1000, height: 500, channels: 3, background: "#c8102e" } })
    .png()
    .toBuffer();

describe("#145 renditions: fit and format", () => {
  it("🔴 F-145.5: `contain` keeps the whole image inside the box, `cover` fills it", async () => {
    const { storage } = fakeStorage();
    const out = await processImage(
      {
        body: await source(),
        contentType: "image/png",
        renditions: {
          covered: { width: 200, height: 200 },
          contained: { width: 200, height: 200, fit: "contain" },
        },
      },
      storage,
    );
    expect([out.variants.covered!.width, out.variants.covered!.height]).toEqual([200, 200]);
    // 2:1 source inside a 200x200 box: 200 wide, 100 high, nothing cropped or padded.
    expect([out.variants.contained!.width, out.variants.contained!.height]).toEqual([200, 100]);
  });

  it("🔴 F-145.5: a format is encoded, stored under its extension and recorded", async () => {
    const { storage, objects } = fakeStorage();
    const out = await processImage(
      {
        body: await source(),
        contentType: "image/png",
        renditions: {
          a: { width: 100, format: "avif" },
          j: { width: 100, format: "jpeg" },
          p: { width: 100, format: "png" },
          w: { width: 100 },
        },
      },
      storage,
    );
    const formatOf = async (name: string) =>
      (await sharp(objects.get(out.variants[name]!.key)!.body).metadata()).format;
    expect(await formatOf("a")).toBe("heif");
    expect(await formatOf("j")).toBe("jpeg");
    expect(await formatOf("p")).toBe("png");
    expect(await formatOf("w")).toBe("webp");
    expect(out.variants.a).toMatchObject({ format: "avif" });
    expect(out.variants.a!.key).toMatch(/\/a\.avif$/);
    expect(out.variants.j!.key).toMatch(/\/j\.jpg$/);
    expect(objects.get(out.variants.j!.key)!.contentType).toBe("image/jpeg");
    // Unnamed means the encoding it has always had.
    expect(out.variants.w!.key).toMatch(/\/w\.webp$/);
  });

  it("🔴 F-145.5: a policy accepts fit and format and refuses what it does not know", () => {
    expect(
      normalizeRenditionSet({ hero: { width: 800, height: 400, fit: "contain", format: "avif" } }),
    ).toEqual({
      hero: { width: 800, height: 400, fit: "contain", format: "avif" },
    });
    for (const bad of [
      { fit: "fill" },
      { format: "gif" },
      { format: 3 },
      { fromVideoAtSec: 1, format: "jpeg" },
    ]) {
      expect(
        () => normalizeRenditionSet({ x: { width: 10, ...bad } }),
        JSON.stringify(bad),
      ).toThrow(ValidationError);
    }
  });

  it("a rendition re-encoded under the same name is not 'already as declared'", () => {
    const stored = { thumb: { key: "k", url: "", width: 1, height: 1, quality: 75 } };
    expect(variantsMatch(stored, { thumb: { width: 1 } })).toBe(true);
    expect(variantsMatch(stored, { thumb: { width: 1, format: "avif" } })).toBe(false);
    expect(
      variantsMatch(
        { thumb: { ...stored.thumb, format: "avif", quality: 55 } },
        { thumb: { format: "avif" } },
      ),
    ).toBe(true);
  });

  it("🔴 a rendition is encoded at the quality its policy names, and says so", async () => {
    const { storage, objects } = fakeStorage();
    // Noise: a flat colour compresses to nothing at any quality.
    const body = await sharp({
      create: {
        width: 400,
        height: 300,
        channels: 3,
        background: "#888",
        noise: { type: "gaussian", mean: 128, sigma: 40 },
      },
    })
      .png()
      .toBuffer();
    const { variants } = await processImage(
      {
        body,
        contentType: "image/png",
        renditions: {
          light: { width: 300, quality: 30 },
          plain: { width: 300 },
          fine: { width: 300, quality: 95 },
          exact: { width: 300, format: "png" },
        },
      },
      storage,
    );
    const sizeOf = (name: string) => objects.get(variants[name]!.key)!.body.length;
    expect(sizeOf("light")).toBeLessThan(sizeOf("plain"));
    expect(sizeOf("plain")).toBeLessThan(sizeOf("fine"));
    expect(Object.fromEntries(Object.entries(variants).map(([n, v]) => [n, v.quality]))).toEqual({
      light: 30,
      plain: 75,
      fine: 95,
      exact: undefined,
    });
  });

  it("a quality is a whole number from 1 to 100, of an encoding that has one", () => {
    expect(normalizeRenditionSet({ x: { width: 10, quality: 60 } })).toEqual({
      x: { width: 10, quality: 60 },
    });
    for (const bad of [
      { quality: 0 },
      { quality: 101 },
      { quality: 70.5 },
      { quality: "70" },
      { quality: 70, format: "png" },
      { quality: 70, fromVideoAtSec: 1 },
    ]) {
      expect(() => normalizeRenditionSet({ x: bad }), JSON.stringify(bad)).toThrow(ValidationError);
    }
  });

  it("🔴 a cut made at another quality is made again, and one from before it was recorded too", () => {
    const cut = { key: "k", url: "", width: 1, height: 1 };
    const matches = (made: object, asked: object) =>
      variantsMatch({ x: { ...cut, ...made } }, { x: { width: 1, ...asked } });
    expect(matches({ quality: 75 }, {})).toBe(true);
    expect(matches({ quality: 75 }, { quality: 60 })).toBe(false);
    expect(matches({}, {}), "made at 80, before 75 was the default").toBe(false);
    expect(matches({}, { quality: 80 })).toBe(true);
    expect(matches({ format: "jpeg" }, { format: "jpeg" })).toBe(true);
    expect(matches({ format: "png" }, { format: "png" })).toBe(true);
  });
});
