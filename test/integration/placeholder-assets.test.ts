import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import {
  ensurePlaceholderAsset,
  placeholderVariants,
} from "../../src/services/media/placeholder-assets.js";
import { findMissingMediaFiles } from "../../src/services/media/missing-files.service.js";
import { assetIdOf } from "../../src/recipes/refs.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { useLocalMedia } from "../helpers/local-media.js";

/**
 * A media record always has its files (#192). A fresh install used to write
 * three rows with none, and a site's logo answered an error.
 *
 *   PA1. a fresh install holds no media record, and no logo or favicon.
 *   PA2. a placeholder a recipe names is stored, original and renditions, at
 *        the sizes its row says, once.
 *   PA3. when storage refuses the files, no row is written, and the recipe step
 *        says which image and why.
 *        A recipe is refused before its first step, never left half-applied.
 *   PA4. a row an older install left without files gets them, under its own keys.
 *   PA5. the doctor's look-up names exactly the rows whose files are missing,
 *        and an outage is an error and never a missing file.
 */

await composeFirstParty();
const media = useLocalMedia();

beforeEach(resetDatabase);

/** The row an install before #192 wrote. */
const oldRow = () =>
  prisma.asset.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      checksum: "seed-logo",
      kind: "IMAGE",
      storageKey: "media/seed-logo.png",
      mimeType: "image/png",
      sizeBytes: 1024,
      width: 400,
      height: 120,
      originalName: "logo.png",
      variants: placeholderVariants("seed-logo", 400, 120),
    },
  });

describe("PA1 — a fresh install", () => {
  it("🔴 holds no media record, and its logo and favicon are null", async () => {
    const installed = await bootstrapInstance(
      prisma,
      { owner: { email: "owner@install.example.test" } },
      { modules: "all" },
    );
    if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
    expect(await prisma.asset.count()).toBe(0);
    for (const key of ["logo", "favicon", "og_image"]) {
      const row = await prisma.setting.findUniqueOrThrow({ where: { key } });
      expect(row.value ?? null, key).toBeNull();
    }
  }, 120_000);
});

describe("PA2 — a placeholder a recipe names", () => {
  it("🔴 is stored with every rendition, at the sizes its row says, and once", async () => {
    const id = await ensurePlaceholderAsset("hero");
    const row = await prisma.asset.findUniqueOrThrow({ where: { id: id! } });
    expect(row).toMatchObject({ storageTarget: "local", organizationId: ROOT_ORGANIZATION_ID });
    const cuts = Object.values(
      row.variants as Record<string, { key: string; width: number; height: number }>,
    );
    expect(cuts).toHaveLength(4);
    for (const file of [{ key: row.storageKey, width: row.width, height: row.height }, ...cuts]) {
      const { width, height } = await sharp(join(media.root, file.key)).metadata();
      expect({ width, height }, file.key).toEqual({ width: file.width, height: file.height });
    }
    expect(await ensurePlaceholderAsset("hero")).toBe(id);
    expect(await prisma.asset.count()).toBe(1);
  });

  it("a name that is no placeholder is refused by name, and writes nothing", async () => {
    await expect(assetIdOf("nope")).rejects.toThrow('no placeholder asset "nope"');
    expect(await prisma.asset.count()).toBe(0);
  });
});

describe("PA3 — storage that refuses", () => {
  it("🔴 writes no row, and the step names the image", async () => {
    const { resetMediaStorage } = await import("../../src/lib/storage/s3-storage.js");
    // A directory that cannot be made: its parent is a file.
    process.env.MEDIA_LOCAL_ROOT = "/dev/null/media";
    resetMediaStorage();
    try {
      await expect(assetIdOf("product")).rejects.toThrow(
        /the placeholder image "product" could not be stored/,
      );
    } finally {
      process.env.MEDIA_LOCAL_ROOT = media.root;
      resetMediaStorage();
    }
    expect(await prisma.asset.count()).toBe(0);
  });

  it("🔴 refuses a recipe before its first step, and a second run applies it", async () => {
    const { resetMediaStorage } = await import("../../src/lib/storage/s3-storage.js");
    const { applyRecipe } = await import("../../src/recipes/engine.js");
    const { loadFirstPartyRecipe } = await import("../../src/recipes/first-party.js");
    await bootstrapInstance(
      prisma,
      { owner: { email: "owner@install.example.test" } },
      { modules: "all" },
    );
    const titleBefore = await prisma.setting.findUnique({ where: { key: "tagline" } });
    const apply = () => applyRecipe(loadFirstPartyRecipe("corporate-site")!, { modules: "all" });
    process.env.MEDIA_LOCAL_ROOT = "/dev/null/media";
    resetMediaStorage();
    try {
      await expect(apply()).rejects.toMatchObject({
        name: "RecipeRefusedError",
        message: expect.stringMatching(/placeholder image "hero" could not be stored.*MEDIA_/s),
      });
    } finally {
      process.env.MEDIA_LOCAL_ROOT = media.root;
      resetMediaStorage();
    }
    expect(await prisma.recipeApplication.count()).toBe(0);
    expect(await prisma.setting.findUnique({ where: { key: "tagline" } })).toEqual(titleBefore);
    expect(await prisma.entry.count({ where: { contentType: { key: "landing" } } })).toBe(0);
    await apply();
    expect((await prisma.recipeApplication.findFirstOrThrow()).status).toBe("APPLIED");
  }, 120_000);
});

describe("PA4, PA5 — a row an older install left without files", () => {
  it("🔴 is named by the look-up, and gets its files when a recipe names it", async () => {
    // Another case's files would hide what is asserted here.
    expect(existsSync(join(media.root, "media", "seed-logo.png"))).toBe(false);
    const row = await oldRow();
    const hero = await ensurePlaceholderAsset("hero");
    expect(await findMissingMediaFiles()).toEqual({
      total: 2,
      examined: 2,
      missing: [{ id: row.id, name: "logo.png" }],
    });
    // Named however many newer records there are.
    expect((await findMissingMediaFiles(1)).missing.map((m) => m.id)).toEqual([row.id]);

    expect(await ensurePlaceholderAsset("logo")).toBe(row.id);
    expect(readdirSync(join(media.root, "media", "seed-logo")).sort()).toEqual([
      "card.webp",
      "full.webp",
      "thumb.webp",
      "webp.webp",
    ]);
    expect((await findMissingMediaFiles()).missing).toEqual([]);
    expect(hero).not.toBe(row.id);
  });

  it("a rendition missing beside its original is a missing file too", async () => {
    const id = await ensurePlaceholderAsset("product");
    const { rmSync } = await import("node:fs");
    rmSync(join(media.root, "media", "seed-product", "thumb.webp"));
    expect((await findMissingMediaFiles()).missing).toEqual([{ id, name: "product.png" }]);
  });

  it("🔴 a store that cannot be asked is an error, not a missing file", async () => {
    await prisma.asset.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        checksum: "sum",
        kind: "IMAGE",
        storageKey: "media/x.png",
        storageTarget: "nowhere",
        mimeType: "image/png",
        sizeBytes: 1,
        originalName: "x.png",
        variants: {},
      },
    });
    await expect(findMissingMediaFiles()).rejects.toThrow(/nowhere/);
  });
});
