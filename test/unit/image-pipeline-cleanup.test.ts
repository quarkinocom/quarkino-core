import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { processImage } from "../../src/services/media/image-pipeline.js";
import { UnsupportedMediaError } from "../../src/utils/app-error.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

/**
 * An upload that does not finish leaves nothing in the bucket (#923).
 *
 * The endpoint scenario in `media-library.test.ts` covers the case the issue
 * reports — a truncated image, which now fails on the FIRST rendition's decode
 * and so writes nothing at all. That scenario passes with the cleanup deleted,
 * because there is nothing to clean up: ordering alone handles it.
 *
 * 🔴 Which is exactly why this file exists. The cleanup is for the case
 * ordering cannot reach — a rendition that fails **after an earlier one was
 * written** — and a repair whose only test passes without it is a repair
 * nothing is holding. The failure is injected on the storage double's second
 * write, which is the cheapest way to reach a state real bytes cannot be relied
 * on to produce.
 */

const FIXTURES = fileURLToPath(new URL("../fixtures/media/", import.meta.url));

/** A storage double that fails the Nth write, and remembers what survived. */
function failingOnWrite(failAt: number) {
  const objects = new Map<string, Buffer>();
  let writes = 0;
  const storage = {
    put: async ({ body, key }: { body: Buffer; contentType: string; key?: string }) => {
      writes += 1;
      if (writes === failAt) throw new Error("injected storage failure");
      const storageKey = key ?? `media/original-${body.length}`;
      objects.set(storageKey, body);
      return storageKey;
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
    publicUrl: (key: string) => `/media/${key}`,
  } as unknown as MediaStorage;
  return { storage, objects, writes: () => writes };
}

const RENDITIONS = { thumb: { width: 64 }, card: { width: 128 }, full: {} };

describe("a pipeline that throws part-way leaves nothing behind (#923)", () => {
  it("removes the renditions it already wrote when a later one fails", async () => {
    const body = await readFile(`${FIXTURES}focal-source.png`);
    const { storage, objects, writes } = failingOnWrite(2);

    await expect(
      processImage({ body, contentType: "image/png", renditions: RENDITIONS }, storage),
    ).rejects.toThrow("injected storage failure");

    // The failure must actually have fired, or the assertion below is about
    // nothing: it passes trivially against a pipeline that wrote zero objects.
    expect(writes(), "the injected failure must have been reached").toBeGreaterThanOrEqual(2);
    expect([...objects.keys()], "a call that did not finish left an object behind").toEqual([]);
  });

  it("re-throws a storage failure as itself, and does not call it a bad image", async () => {
    // 🔴 The discriminating half. Cleanup must not become translation: a
    // storage outage is a server fault and a 500, and a `catch` that gave every
    // error a client status is the defect #968 was, one task earlier.
    const body = await readFile(`${FIXTURES}focal-source.png`);
    const { storage } = failingOnWrite(1);

    await expect(
      processImage({ body, contentType: "image/png", renditions: RENDITIONS }, storage),
    ).rejects.not.toBeInstanceOf(UnsupportedMediaError);
  });

  it("writes the original LAST, so a decode failure writes nothing at all", async () => {
    // The ordering half, asserted on a successful call: the original is the
    // final write, so every earlier throw happens before it exists.
    const body = await readFile(`${FIXTURES}focal-source.png`);
    const order: string[] = [];
    const objects = new Map<string, Buffer>();
    const storage = {
      put: async ({ body: bytes, key }: { body: Buffer; contentType: string; key?: string }) => {
        const storageKey = key ?? `media/original-${bytes.length}`;
        order.push(storageKey);
        objects.set(storageKey, bytes);
        return storageKey;
      },
      delete: async (key: string) => void objects.delete(key),
      publicUrl: (key: string) => `/media/${key}`,
    } as unknown as MediaStorage;

    const result = await processImage(
      { body, contentType: "image/png", renditions: RENDITIONS },
      storage,
    );
    expect(order).toHaveLength(Object.keys(RENDITIONS).length + 1);
    expect(order.at(-1), "the original must be the last thing written").toBe(result.storageKey);
  });
});
