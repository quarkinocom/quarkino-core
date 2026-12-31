import { composeFirstParty } from "../helpers/composition.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { deleteMedia, getMediaUsages } from "../../src/services/media/media.service.js";
import { attach } from "../../src/services/media/attachments/attachment.service.js";
import { AuditAction } from "../../src/services/audit/audit.service.js";
import { AppError } from "../../src/utils/app-error.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

// A write to an asset states an event, which its unit has to declare.
await composeFirstParty();

/**
 * What happens to an asset something still uses (M36 T36.2c, D36.2).
 *
 * REFUSED, with the usages named — not cascaded. Three reasons that agree: it
 * is what content systems do, it is already this repository's answer for an
 * item field that still holds values (T35.2c), and content-addressed keys make
 * a cascade unsafe because two assets may share bytes.
 */

function recordingStorage() {
  const deleted: string[] = [];
  const storage = {
    put: async () => "media/x",
    get: async () => ({ body: Buffer.alloc(0), contentType: "application/pdf" }),
    delete: async (key: string) => {
      deleted.push(key);
    },
    publicUrl: (key: string) => `/media/${key}`,
  } as unknown as MediaStorage;
  return { storage, deleted };
}

async function makeAsset(suffix: string, variants: Prisma.InputJsonValue = {}) {
  return prisma.asset.create({
    data: {
      organizationId: "org_root",
      kind: "RAW",
      storageKey: `media/del-${suffix}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 4,
      originalName: `${suffix}.pdf`,
      checksum: `del-${suffix}`,
      variants,
    },
  });
}

async function refusal(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.messageKey : `unexpected: ${String(error)}`;
  }
}

describe("asset deletion (T36.2c)", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  describe("AC1 — an attached asset is refused, and the count is named", () => {
    it("refuses, says how many, and deletes nothing", async () => {
      const { storage, deleted } = recordingStorage();
      const asset = await makeAsset("attached");
      await attach({ ownerType: "ugc_post", ownerId: "p1" }, "attachment", { assetId: asset.id });

      expect(await refusal(() => deleteMedia(asset.id, storage))).toBe(
        "attachment.asset_still_attached",
      );
      expect(deleted).toEqual([]);
      expect(await prisma.asset.count({ where: { id: asset.id } })).toBe(1);
    });

    it("carries the count in the error, so the operator learns the size of the problem", async () => {
      const { storage } = recordingStorage();
      const asset = await makeAsset("counted");
      await attach({ ownerType: "ugc_post", ownerId: "p1" }, "attachment", { assetId: asset.id });
      await attach({ ownerType: "term", ownerId: "t1" }, "image", { assetId: asset.id });

      try {
        await deleteMedia(asset.id, storage);
        expect.unreachable("the deletion should have been refused");
      } catch (error) {
        expect((error as AppError).messageParams).toMatchObject({ count: 2 });
      }
    });
  });

  describe("AC2 — usages name every owner type and id", () => {
    it("lists each place the asset appears, with its role", async () => {
      const asset = await makeAsset("usages");
      await attach({ ownerType: "ugc_post", ownerId: "p1" }, "attachment", { assetId: asset.id });
      await attach({ ownerType: "menu_item", ownerId: "m1" }, "icon", { assetId: asset.id });

      const usages = await getMediaUsages(asset.id);
      expect(usages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ ownerType: "ugc_post", ownerId: "p1", group: "attachment" }),
          expect.objectContaining({ ownerType: "menu_item", ownerId: "m1", group: "icon" }),
        ]),
      );
    });
  });

  describe("AC3 — an unattached asset goes, row and object together", () => {
    it("removes the row and every stored object it owned", async () => {
      const { storage, deleted } = recordingStorage();
      const asset = await makeAsset("free", {
        thumb: { key: "media/del-free/thumb.webp", url: "", width: 1, height: 1 },
      });

      await deleteMedia(asset.id, storage);

      expect(await prisma.asset.count({ where: { id: asset.id } })).toBe(0);
      expect(deleted.sort()).toEqual(["media/del-free.pdf", "media/del-free/thumb.webp"]);
    });
  });

  describe("#158 — sharing is counted in the asset's own location", () => {
    it("🔴 a twin in ANOTHER location does not keep this asset's bytes alive", async () => {
      // Finding 6 of the storage audit: the count ignored the location, so a
      // twin in another bucket — which holds its own copy — left these bytes
      // in this one for ever.
      const { storage, deleted } = recordingStorage();
      const asset = await makeAsset("elsewhere");
      await prisma.asset.update({ where: { id: asset.id }, data: { storageTarget: "s3" } });
      await prisma.asset.create({
        data: {
          organizationId: "org_root",
          kind: "RAW",
          storageKey: asset.storageKey,
          mimeType: "application/pdf",
          sizeBytes: 4,
          originalName: "twin.pdf",
          checksum: asset.checksum,
          storageTarget: "local",
        },
      });

      await deleteMedia(asset.id, storage);

      expect(deleted).toEqual([asset.storageKey]);
    });

    it("a twin in the SAME location still keeps them, an unstamped one included", async () => {
      const { storage, deleted } = recordingStorage();
      const asset = await makeAsset("same-place");
      await prisma.asset.update({ where: { id: asset.id }, data: { storageTarget: "s3" } });
      // No location: a row older than #158, resolved to the environment's mode
      // — `s3` in the suite — which is the same place.
      await prisma.asset.create({
        data: {
          organizationId: "org_root",
          kind: "RAW",
          storageKey: asset.storageKey,
          mimeType: "application/pdf",
          sizeBytes: 4,
          originalName: "twin.pdf",
          checksum: asset.checksum,
        },
      });

      await deleteMedia(asset.id, storage);

      expect(deleted).toEqual([]);
    });
  });

  describe("AC4 — the row goes before the object", () => {
    it("leaves no row pointing at nothing when storage fails", async () => {
      const asset = await makeAsset("storage-fails");
      const failing = {
        put: async () => "x",
        get: async () => ({ body: Buffer.alloc(0), contentType: "application/pdf" }),
        delete: async () => {
          throw new Error("the bucket is unreachable");
        },
        publicUrl: (key: string) => key,
      } as unknown as MediaStorage;

      await expect(deleteMedia(asset.id, failing)).rejects.toThrow("unreachable");

      // The row is already gone. The other order would leave a row pointing at
      // an object that may or may not exist — a broken asset every reader trips
      // over — where this one leaves an unreferenced object, which costs money
      // and nothing else.
      expect(await prisma.asset.count({ where: { id: asset.id } })).toBe(0);
    });

    it("leaves the bytes alone when another asset shares the checksum", async () => {
      const { storage, deleted } = recordingStorage();
      const asset = await makeAsset("shared");
      // The twin holds the SAME storage key, which is what #739 made possible
      // and what makes this check load-bearing rather than a precaution. It
      // was written while `storage_key` was unique, when two rows could only
      // ever share VARIANT keys derived from the checksum; now they share the
      // original too, and deleting one asset would take the other's file.
      await prisma.asset.create({
        data: {
          id: "asset_twin",
          organizationId: "org_root",
          kind: "RAW",
          storageKey: asset.storageKey,
          mimeType: "text/plain",
          sizeBytes: 4,
          originalName: "twin.txt",
          checksum: asset.checksum,
        },
      });

      await deleteMedia(asset.id, storage);

      expect(deleted, "the twin's original was deleted with its sibling's row").toEqual([]);
      expect(await prisma.asset.count({ where: { id: "asset_twin" } })).toBe(1);
      // And the twin still points at bytes that are still there.
      expect(
        (await prisma.asset.findUniqueOrThrow({ where: { id: "asset_twin" } })).storageKey,
      ).toBe(asset.storageKey);
    });
  });

  describe("force proceeds, and leaves a trace", () => {
    it("deletes despite the usages and audits who chose to", async () => {
      const { storage, deleted } = recordingStorage();
      const asset = await makeAsset("forced");
      await attach({ ownerType: "ugc_post", ownerId: "p1" }, "attachment", { assetId: asset.id });

      await deleteMedia(asset.id, storage, { force: true, actorId: "user_operator" });

      expect(await prisma.asset.count({ where: { id: asset.id } })).toBe(0);
      expect(deleted).toContain(asset.storageKey);
      // Cascading the attachments is the FK's job — an attachment is a link,
      // not a document, so it goes with the thing it points at.
      expect(await prisma.attachment.count({ where: { assetId: asset.id } })).toBe(0);

      const audited = await prisma.auditLog.findFirst({
        where: { action: AuditAction.MediaForceDeleted, targetId: asset.id },
      });
      expect(audited).not.toBeNull();
      expect(audited!.actorId).toBe("user_operator");
      expect(audited!.metadata).toMatchObject({ attachments: 1 });
    });

    it("audits nothing when there was nothing to force", async () => {
      const { storage } = recordingStorage();
      const asset = await makeAsset("unforced");
      await deleteMedia(asset.id, storage, { force: true });
      // An audit entry here would mean "somebody forced a deletion" for every
      // ordinary delete, which makes the log useless for finding the real ones.
      expect(
        await prisma.auditLog.count({ where: { action: AuditAction.MediaForceDeleted } }),
      ).toBe(0);
    });
  });
});
