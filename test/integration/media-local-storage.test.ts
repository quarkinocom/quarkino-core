import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { createLocalStorage } from "../../src/lib/storage/local-storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import {
  acceptUpload,
  deleteMedia,
  uploadFormFile,
  uploadMedia,
} from "../../src/services/media/media.service.js";
import { POLICY_KEY } from "../../src/services/media/policy-defaults.js";
import { collectStream } from "../helpers/storage.js";
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * The media service, run against the LOCAL driver rather than a fake (M60
 * T60.1 AC 5).
 *
 * ## Why this is not the same test as the ones that already pass
 *
 * Every existing media suite hands the service an in-memory object shaped like
 * `MediaStorage`. That proves the service, and says nothing about whether an
 * instance with no bucket actually works — the fakes are written to satisfy the
 * caller, so a driver that stored nothing, lost the content type, or could not
 * nest a key would pass all of them. This runs the real service against the
 * real filesystem driver and asserts on the files on disk.
 *
 * That matters because #50 keeps the in-process path as a FIRST-CLASS
 * deployment shape, not a fallback in name, and a fallback nothing exercises is
 * a fallback that does not exist.
 *
 * Scenario-first:
 *   ML1. an image upload lands its original AND its renditions as real files,
 *        and the asset row points at them.
 *   ML2. dedupe behaves exactly as it does on the fake: identical bytes reuse
 *        the asset, and nothing is written twice.
 *   ML3. a document upload round-trips its bytes unchanged.
 *   ML4. a delete removes the object as well as the row.
 *   ML5. an SVG is sanitised before it reaches the disk — the treatment is the
 *        service's, and swapping the driver must not change it.
 */

let storage: MediaStorage;
let root: string;

beforeEach(async () => {
  await resetDatabase();
  root = await mkdtemp(join(tmpdir(), "m60-media-"));
  storage = createLocalStorage({
    root,
    publicBaseUrl: "https://cdn.test/objects",
    uploadUrl: "http://localhost:4000/media/uploads/local",
    signingSecret: "a-signing-secret-long-enough-for-the-test",
  });
});

/** A real PNG, so the sniffer and `sharp` both see what they expect. */
function png(width = 64, height = 64): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } },
  })
    .png()
    .toBuffer();
}

const PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n"),
  Buffer.alloc(64, 0x20),
  Buffer.from("%%EOF"),
]);

/** Every file the driver has written, as keys relative to the root. */
async function storedKeys(): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const next = join(dir, entry.name);
      const key = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(next, key);
      else out.push(key);
    }
  };
  await walk(root, "");
  return out.sort();
}

describe("the media service on the local driver (M60 T60.1 AC 5)", () => {
  it("ML1: an image upload writes its original and its renditions to disk", async () => {
    const asset = await uploadMedia(
      {
        organizationId: ROOT_ORGANIZATION_ID,
        body: await png(),
        contentType: "image/png",
        originalName: "hero.png",
      },
      storage,
    );

    expect(asset.kind).toBe("IMAGE");
    const keys = await storedKeys();
    // The ORIGINAL, plus one file per rendition the default policy implies.
    expect(keys).toContain(asset.storageKey);
    const variants = asset.variants as Record<string, { key: string }>;
    expect(Object.keys(variants).length).toBeGreaterThan(0);
    for (const variant of Object.values(variants)) {
      expect(keys, `rendition ${variant.key} never reached the disk`).toContain(variant.key);
    }
    // Read one back through the driver rather than off the filesystem, so the
    // whole round trip — key derivation, nesting, read — is what is asserted.
    const first = Object.values(variants)[0]!;
    expect((await collectStream((await storage.getObject(first.key)).body)).length).toBeGreaterThan(
      0,
    );
  });

  it("ML2: identical bytes reuse the asset and write nothing new", async () => {
    const body = await png(32, 32);
    const first = await uploadMedia(
      {
        organizationId: ROOT_ORGANIZATION_ID,
        body,
        contentType: "image/png",
        originalName: "a.png",
      },
      storage,
    );
    const after = await storedKeys();

    const second = await uploadMedia(
      {
        organizationId: ROOT_ORGANIZATION_ID,
        body,
        contentType: "image/png",
        originalName: "b.png",
      },
      storage,
    );

    expect(second.id).toBe(first.id);
    expect(await storedKeys()).toEqual(after);
    expect(await prisma.asset.count()).toBe(1);
  });

  /**
   * ML2b/ML2c (#740) — the SAME dedupe, concurrently, which is a different
   * claim from ML2.
   *
   * `storeAccepted` reads the checksum and then writes, and a read-then-write
   * is not atomic. Both callers miss the lookup, both derive the same
   * content-addressed key, and the loser's insert violates `Asset.storageKey`
   * — which used to reach the caller as a 500 for a request that did nothing
   * wrong and whose answer already existed.
   *
   * **ML2c is the discriminator, and ML2b is not.** Measured rather than
   * reasoned: with the recovery removed, three runs failed ML2c three times
   * and ML2b once. The document path has no
   * processing step, so both calls reach `createAsset` together on every run.
   * The image path awaits `processImage`, and how long sharp takes decides
   * whether the second call is still ahead of the first one's insert — so on
   * a given run it may collide or may simply find the finished row. Its
   * assertion is true either way, which is why it stays; it is a second shape
   * rather than the proof.
   */
  it("ML2b: two CONCURRENT identical image uploads both get the one asset", async () => {
    const body = await png(48, 48);
    const [a, b] = await Promise.all([
      uploadMedia(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body,
          contentType: "image/png",
          originalName: "a.png",
        },
        storage,
      ),
      uploadMedia(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body,
          contentType: "image/png",
          originalName: "b.png",
        },
        storage,
      ),
    ]);

    expect(a.id).toBe(b.id);
    expect(await prisma.asset.count()).toBe(1);
  });

  it("ML2c: and documents, which reach the write together on every run", async () => {
    const [a, b] = await Promise.all([
      uploadFormFile(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: PDF,
          contentType: "application/pdf",
          originalName: "a.pdf",
        },
        storage,
      ),
      uploadFormFile(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: PDF,
          contentType: "application/pdf",
          originalName: "b.pdf",
        },
        storage,
      ),
    ]);

    expect(a.id).toBe(b.id);
    expect(await prisma.asset.count()).toBe(1);
  });

  it("ML3: a document round-trips its bytes unchanged", async () => {
    const asset = await uploadFormFile(
      {
        organizationId: ROOT_ORGANIZATION_ID,
        body: PDF,
        contentType: "application/pdf",
        originalName: "form.pdf",
      },
      storage,
    );
    expect(asset.kind).toBe("RAW");
    expect(await collectStream((await storage.getObject(asset.storageKey)).body)).toEqual(PDF);
    expect((await storage.headObject(asset.storageKey))?.contentLength).toBe(PDF.length);
  });

  it("ML4: deleting an asset removes its object as well as its row", async () => {
    const asset = await uploadFormFile(
      {
        organizationId: ROOT_ORGANIZATION_ID,
        body: PDF,
        contentType: "application/pdf",
        originalName: "form.pdf",
      },
      storage,
    );
    await deleteMedia(asset.id, storage);

    expect(await prisma.asset.findUnique({ where: { id: asset.id } })).toBeNull();
    // The OBJECT, asserted directly. A count of files would be satisfied by a
    // delete that removed the wrong one.
    expect(await storage.headObject(asset.storageKey)).toBeNull();
  });

  it("ML5: an SVG is sanitised before it reaches the disk", async () => {
    const hostile = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect/></svg>',
      "utf8",
    );
    const asset = await acceptUpload(
      {
        organizationId: ROOT_ORGANIZATION_ID,
        body: hostile,
        contentType: "image/svg+xml",
        originalName: "icon.svg",
        policyKey: POLICY_KEY.Default,
      },
      storage,
    );

    const stored = (await collectStream((await storage.getObject(asset.storageKey)).body)).toString(
      "utf8",
    );
    // The treatment belongs to the service; the driver must not change it.
    expect(stored).not.toContain("<script");
    expect(stored).toContain("<rect");
  });
});
