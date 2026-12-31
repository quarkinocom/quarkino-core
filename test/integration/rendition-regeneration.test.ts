import { beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { Readable } from "node:stream";
import { prisma, resetDatabase } from "../helpers/db.js";
import type { Prisma } from "../../src/generated/prisma/client.js";
import {
  regeneratePolicyRenditions,
  rebuildsAtOnce,
  variantsMatch,
} from "../../src/services/media/regeneration.service.js";
import { acceptUpload } from "../../src/services/media/media.service.js";
import { POLICY_KEY } from "../../src/services/media/policy-defaults.js";
import { DEFAULT_IMAGE_RENDITIONS } from "../../src/services/media/image-pipeline.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * Rebuilding a policy's renditions (M36 T36.4a/T36.4b).
 *
 * The reason `Asset.uploadPolicyId` exists: change what a policy implies and the
 * library can be brought up to it without anybody re-uploading anything. The
 * dangerous property is the one nobody notices until it is too late — a
 * regeneration that damages ORIGINALS is unrecoverable, because there is
 * nothing left to regenerate from — so that gets its own assertion.
 */

function memoryStorage() {
  const objects = new Map<string, Buffer>();
  const writes: string[] = [];
  const storage = {
    put: async ({ body, key }: { body: Buffer; contentType: string; key?: string }) => {
      const storageKey = key ?? `media/${objects.size}-${body.length}.png`;
      objects.set(storageKey, body);
      writes.push(storageKey);
      return storageKey;
    },
    getObject: async (key: string) => {
      const body = objects.get(key);
      if (!body) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      return { body: Readable.from(body), contentType: "image/png" };
    },
    headObject: async (key: string) => (objects.has(key) ? {} : null),
    delete: async (key: string) => {
      objects.delete(key);
    },
    publicUrl: (key: string) => `/media/${key}`,
  } as unknown as MediaStorage;
  return { storage, objects, writes };
}

async function png(width: number) {
  return sharp({ create: { width, height: width, channels: 3, background: "#eee" } })
    .png()
    .toBuffer();
}

async function policyWith(renditionSet: Prisma.InputJsonValue, key = "renditions_test") {
  return prisma.uploadPolicy.create({
    data: {
      key,
      name: "Renditions",
      maxBytes: 10_000_000,
      allowedKinds: ["IMAGE"],
      allowedMimeTypes: ["image/png"],
      renditionSet,
    },
  });
}

describe("rendition sets and regeneration (T36.4)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describe("T36.4a — a policy declares what it implies", () => {
    it("AC1: produces exactly the renditions the policy names", async () => {
      const { storage } = memoryStorage();
      const policy = await policyWith({ thumb: { width: 40 }, card: { width: 80 } });
      const asset = await acceptUpload(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: await png(200),
          contentType: "image/png",
          originalName: "a.png",
          policyKey: policy.key,
        },
        storage,
      );
      expect(Object.keys(asset.variants as object).sort()).toEqual(["card", "thumb"]);
    });

    it("AC2: a policy declaring none produces none, and the original is served", async () => {
      const { storage } = memoryStorage();
      const policy = await policyWith({}, "no_renditions");
      const asset = await acceptUpload(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: await png(120),
          contentType: "image/png",
          originalName: "b.png",
          policyKey: policy.key,
        },
        storage,
      );
      expect(asset.variants).toEqual({});
      // The original is still stored and still addressable — "no renditions"
      // must not mean "no file".
      expect(asset.storageKey).toMatch(/^media\//);
    });

    it("AC3: the default policy produces what the pipeline's constant always produced", async () => {
      const { storage } = memoryStorage();
      const asset = await acceptUpload(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: await png(300),
          contentType: "image/png",
          originalName: "c.png",
          policyKey: POLICY_KEY.Default,
        },
        storage,
      );
      // Asserted against the pipeline's own declaration, not a literal — the
      // point of the AC is that nothing changed on upgrade.
      expect(Object.keys(asset.variants as object).sort()).toEqual(
        Object.keys(DEFAULT_IMAGE_RENDITIONS).sort(),
      );
    });
  });

  describe("T36.4b — regeneration", () => {
    it("AC1: gains the new renditions and loses the removed ones", async () => {
      const { storage, objects } = memoryStorage();
      const policy = await policyWith({ thumb: { width: 40 }, card: { width: 80 } });
      const asset = await acceptUpload(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: await png(200),
          contentType: "image/png",
          originalName: "d.png",
          policyKey: policy.key,
        },
        storage,
      );
      const removedKey = (asset.variants as Record<string, { key: string }>).card!.key;
      expect(objects.has(removedKey)).toBe(true);

      await prisma.uploadPolicy.update({
        where: { id: policy.id },
        data: { renditionSet: { thumb: { width: 40 }, wide: { width: 160 } } },
      });
      const counts = await regeneratePolicyRenditions(policy.id, storage);

      expect(counts).toMatchObject({ processed: 1, failed: 0 });
      const after = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
      expect(Object.keys(after.variants as object).sort()).toEqual(["thumb", "wide"]);
      // …and the object for the rendition nobody declares any more is gone, so
      // "loses removed ones" is true of storage and not only of the row.
      expect(objects.has(removedKey)).toBe(false);
    });

    it("🔴 keeps a size that a twin from before scoped keys still names", async () => {
      const { storage, objects } = memoryStorage();
      const policy = await policyWith({ thumb: { width: 40 } });
      const other = await policyWith({ thumb: { width: 40 } }, "renditions_twin");
      const body = await png(200);
      const upload = (policyKey: string) =>
        acceptUpload(
          {
            organizationId: ROOT_ORGANIZATION_ID,
            body,
            contentType: "image/png",
            originalName: "twin.png",
            policyKey,
          },
          storage,
        );
      const [mine, twin] = [await upload(policy.key), await upload(other.key)];
      // As both rows were before a key named its organisation and its policy.
      const old = `media/${mine.checksum}/thumb.webp`;
      objects.set(old, body);
      await prisma.asset.updateMany({
        where: { id: { in: [mine.id, twin.id] } },
        data: { variants: { thumb: { key: old, width: 41, height: 41 } } },
      });

      await regeneratePolicyRenditions(policy.id, storage);
      expect(objects.has(old), "the twin still names it").toBe(true);
      await regeneratePolicyRenditions(other.id, storage);
      expect(objects.has(old), "nobody names it any more").toBe(false);
    });

    it("does not re-upload the original it is regenerating (#751)", async () => {
      const { storage, objects, writes } = memoryStorage();
      const policy = await policyWith({ thumb: { width: 40 } });
      // Kept, because the assertion is about these BYTES. Comparing keys does
      // not work and looks like it does: the pipeline derives a fresh key when
      // it re-uploads, so a key-based check passes against the defect.
      const original = await png(180);
      await acceptUpload(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: original,
          contentType: "image/png",
          originalName: "f.png",
          policyKey: policy.key,
        },
        storage,
      );

      await prisma.uploadPolicy.update({
        where: { id: policy.id },
        data: { renditionSet: { thumb: { width: 40 }, card: { width: 90 } } },
      });

      // Everything written from here on is this pass's doing. The upload above
      // is what put the original there, and counting its write as the pass's
      // would make this pass on any implementation.
      writes.length = 0;
      expect(await regeneratePolicyRenditions(policy.id, storage)).toMatchObject({ processed: 1 });

      expect(writes.length, "the pass wrote nothing at all — the corpus is empty").toBeGreaterThan(
        0,
      );
      const rewrote = writes.filter((key) => objects.get(key)?.equals(original));
      expect(
        rewrote,
        "the original's bytes were uploaded again by a pass that only rebuilds derived renditions",
      ).toEqual([]);
    });

    it("AC2: re-running does not redo finished work", async () => {
      const { storage } = memoryStorage();
      const policy = await policyWith({ thumb: { width: 40 } });
      await acceptUpload(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: await png(150),
          contentType: "image/png",
          originalName: "e.png",
          policyKey: policy.key,
        },
        storage,
      );

      await prisma.uploadPolicy.update({
        where: { id: policy.id },
        data: { renditionSet: { thumb: { width: 40 }, card: { width: 90 } } },
      });
      expect(await regeneratePolicyRenditions(policy.id, storage)).toMatchObject({ processed: 1 });
      // The second pass walks straight past it, which is what makes an
      // interrupted run resumable without a progress table.
      expect(await regeneratePolicyRenditions(policy.id, storage)).toMatchObject({
        processed: 0,
        skipped: 1,
      });
    });

    it("AC3: an asset whose original has gone is skipped and reported, not fatal", async () => {
      const { storage, objects } = memoryStorage();
      const policy = await policyWith({ thumb: { width: 40 } });
      const [missing, present] = await Promise.all([
        acceptUpload(
          {
            organizationId: ROOT_ORGANIZATION_ID,
            body: await png(100),
            contentType: "image/png",
            originalName: "gone.png",
            policyKey: policy.key,
          },
          storage,
        ),
        acceptUpload(
          {
            organizationId: ROOT_ORGANIZATION_ID,
            body: await png(140),
            contentType: "image/png",
            originalName: "here.png",
            policyKey: policy.key,
          },
          storage,
        ),
      ]);
      objects.delete(missing.storageKey);

      await prisma.uploadPolicy.update({
        where: { id: policy.id },
        data: { renditionSet: { thumb: { width: 40 }, card: { width: 70 } } },
      });
      const counts = await regeneratePolicyRenditions(policy.id, storage);

      // One missing object must not stop the other four thousand.
      expect(counts).toMatchObject({ processed: 1, failed: 1 });
      const survivor = await prisma.asset.findUniqueOrThrow({ where: { id: present.id } });
      expect(Object.keys(survivor.variants as object).sort()).toEqual(["card", "thumb"]);
      // …and the failed one keeps what it had rather than being emptied.
      const failed = await prisma.asset.findUniqueOrThrow({ where: { id: missing.id } });
      expect(Object.keys(failed.variants as object)).toEqual(["thumb"]);
    });

    it("🔴 rebuilds a few pictures at once, and never more than four", async () => {
      const { storage, objects } = memoryStorage();
      const policy = await policyWith({ thumb: { width: 40 } });
      const ids: string[] = [];
      for (let i = 0; i < 9; i += 1) {
        const asset = await acceptUpload(
          {
            organizationId: ROOT_ORGANIZATION_ID,
            body: await png(100 + i),
            contentType: "image/png",
            originalName: `${i}.png`,
            policyKey: policy.key,
          },
          storage,
        );
        ids.push(asset.id);
        // One whose original is gone, among the others of its group.
        if (i === 2) objects.delete(asset.storageKey);
      }
      await prisma.uploadPolicy.update({
        where: { id: policy.id },
        data: { renditionSet: { thumb: { width: 40 }, wide: { width: 80 } } },
      });

      let open = 0;
      let most = 0;
      const slow = {
        ...storage,
        getObject: async (key: string) => {
          open += 1;
          most = Math.max(most, open);
          await new Promise((resolve) => setTimeout(resolve, 50));
          open -= 1;
          return storage.getObject(key);
        },
      } as MediaStorage;
      const counts = await regeneratePolicyRenditions(policy.id, slow);

      expect(most).toBe(rebuildsAtOnce());
      expect([1, 2, 4, 48].map(rebuildsAtOnce)).toEqual([1, 2, 4, 4]);
      expect(counts).toEqual({ processed: 8, skipped: 0, failed: 1 });
      const rows = await prisma.asset.findMany({ where: { id: { in: ids } } });
      const rebuilt = rows.filter((row) => "wide" in (row.variants as object));
      expect(rebuilt).toHaveLength(8);
      for (const row of rebuilt) {
        for (const cut of Object.values(row.variants as Record<string, { key: string }>)) {
          expect(objects.has(cut.key)).toBe(true);
        }
      }
    });

    it("AC5: the originals are never modified", async () => {
      const { storage, objects } = memoryStorage();
      const policy = await policyWith({ thumb: { width: 40 } });
      const asset = await acceptUpload(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: await png(200),
          contentType: "image/png",
          originalName: "orig.png",
          policyKey: policy.key,
        },
        storage,
      );
      const before = Buffer.from(objects.get(asset.storageKey)!);

      await prisma.uploadPolicy.update({
        where: { id: policy.id },
        data: { renditionSet: { thumb: { width: 20 }, card: { width: 60 } } },
      });
      await regeneratePolicyRenditions(policy.id, storage);

      // A regeneration that damages originals is unrecoverable — there is
      // nothing left to regenerate from — so this is asserted byte for byte.
      expect(objects.get(asset.storageKey)!.equals(before)).toBe(true);
      const after = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
      expect(after.storageKey).toBe(asset.storageKey);
      expect(after.checksum).toBe(asset.checksum);
      expect(after.sizeBytes).toBe(asset.sizeBytes);
    });

    it("touches only the assets of the policy it was asked about", async () => {
      const { storage } = memoryStorage();
      const mine = await policyWith({ thumb: { width: 40 } }, "mine");
      const theirs = await policyWith({ thumb: { width: 40 } }, "theirs");
      const other = await acceptUpload(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: await png(90),
          contentType: "image/png",
          originalName: "other.png",
          policyKey: theirs.key,
        },
        storage,
      );

      await prisma.uploadPolicy.update({
        where: { id: mine.id },
        data: { renditionSet: { thumb: { width: 40 }, card: { width: 80 } } },
      });
      await regeneratePolicyRenditions(mine.id, storage);

      const untouched = await prisma.asset.findUniqueOrThrow({ where: { id: other.id } });
      expect(Object.keys(untouched.variants as object)).toEqual(["thumb"]);
    });
  });

  describe("the skip predicate", () => {
    it("compares the declared NAMES, which is what makes a re-run free", () => {
      const now = { quality: 75 };
      expect(variantsMatch({ thumb: now, card: now }, { card: {}, thumb: {} })).toBe(true);
      expect(variantsMatch({ thumb: {} }, { thumb: {}, card: {} })).toBe(false);
      expect(variantsMatch({ thumb: {}, card: {} }, { thumb: {} })).toBe(false);
      expect(variantsMatch({}, {})).toBe(true);
    });
  });
});
