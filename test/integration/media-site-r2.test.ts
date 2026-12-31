import { composeFirstParty } from "../helpers/composition.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { prisma, resetDatabase } from "../helpers/db.js";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { AuditAction } from "../../src/services/audit/audit.service.js";
import { AppError } from "../../src/utils/app-error.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

const cache = vi.hoisted(() => ({ bust: vi.fn(async () => undefined) }));
vi.mock("../../src/lib/cache/content-page-cache.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, bustKernelInput: cache.bust };
});

const { deleteMedia, getMediaUsages, setFocalPoint, setPoster, acceptUploadWithPolicy } =
  await import("../../src/services/media/media.service.js");
const { variantsMatch } = await import("../../src/services/media/regeneration.service.js");
const { runUploadGrantSweep } =
  await import("../../src/services/media/upload-grant-sweep.service.js");
const { confirmUploadGrant } = await import("../../src/services/media/upload-grant.service.js");
const { deleteUploadPolicyDef } = await import("../../src/services/media/policy-admin.service.js");

/**
 * Round two of the media findings of #17: F-406, F-407, F-412, F-413, F-427,
 * F-428, F-429 and F-430.
 */

function memoryStorage() {
  const objects = new Map<string, Buffer>();
  const deleted: string[] = [];
  const storage = {
    put: async ({ body, key }: { body: Buffer; key?: string }) => {
      const at = key ?? `media/${Math.random()}`;
      objects.set(at, body);
      return at;
    },
    delete: async (key: string) => {
      deleted.push(key);
      objects.delete(key);
    },
    getObject: async (key: string) => {
      const body = objects.get(key);
      if (!body) throw new Error("NoSuchKey");
      const { Readable } = await import("node:stream");
      return { body: Readable.from(body), contentLength: body.length };
    },
    headObject: async (key: string) =>
      objects.has(key) ? { contentLength: objects.get(key)!.length } : null,
    publicUrl: (key: string) => `/media/${key}`,
  } as unknown as MediaStorage;
  return { storage, objects, deleted };
}

async function makeAsset(suffix: string, data: Partial<Prisma.AssetUncheckedCreateInput> = {}) {
  return prisma.asset.create({
    data: {
      organizationId: "org_root",
      kind: "RAW",
      storageKey: `media/r2-${suffix}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 4,
      originalName: `${suffix}.pdf`,
      checksum: `r2-${suffix}`,
      ...data,
    },
  });
}

async function refusal(fn: () => Promise<unknown>): Promise<AppError | undefined> {
  try {
    await fn();
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error : undefined;
  }
}

const contentType = () =>
  prisma.contentType.create({
    data: { key: `t${Math.random().toString(36).slice(2, 8)}`, name: "T", kind: "COLLECTION" },
  });

const entryNaming = async (
  assetId: string,
  extra: Partial<Prisma.EntryUncheckedCreateInput> = {},
) => {
  const type = await contentType();
  const slug = `e${Math.random().toString(36).slice(2, 8)}`;
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Names it",
      slug,
      urlEncode: slug,
      status: "PUBLISHED",
      data: { picture: assetId } as never,
      ...extra,
    },
  });
};

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("DELETE /admin/media/{id} — F-406: every deletion is audited", () => {
  it("🔴 F-406: an ordinary delete leaves a row with the actor, the name and forced=false", async () => {
    const { storage } = memoryStorage();
    const asset = await makeAsset("logo");
    await deleteMedia(asset.id, storage, { actorId: "user_operator", cause: "operator" });
    const row = await prisma.auditLog.findFirst({
      where: { targetId: asset.id, action: AuditAction.MediaDeleted },
    });
    expect(row, "who deleted our logo has no answer").not.toBeNull();
    expect(row!.actorId).toBe("user_operator");
    expect(row!.metadata).toMatchObject({ originalName: "logo.pdf", forced: false });
  });

  it("🔴 a delete that does not say it is the operator's leaves no name, only the type and size", async () => {
    // The safe default: a caller that forgets the cause deletes somebody's
    // file without leaving its name behind in the log.
    const { storage } = memoryStorage();
    const asset = await makeAsset("passport-sara");
    await deleteMedia(asset.id, storage);
    const row = await prisma.auditLog.findFirst({
      where: { targetId: asset.id, action: AuditAction.MediaDeleted },
    });
    expect(row, "the deletion was not audited").not.toBeNull();
    expect(row!.metadata).toMatchObject({
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      forced: false,
    });
    expect(JSON.stringify(row!.metadata), "the entry names the file").not.toContain("passport");
  });

  it("🔴 F-406: a forced delete over a text reference is audited as forced", async () => {
    const { storage } = memoryStorage();
    const asset = await makeAsset("text-forced");
    await entryNaming(asset.id);
    await deleteMedia(asset.id, storage, {
      force: true,
      actorId: "user_operator",
      cause: "operator",
    });
    const row = await prisma.auditLog.findFirst({
      where: { targetId: asset.id, action: AuditAction.MediaForceDeleted },
    });
    expect(row).not.toBeNull();
    expect(row!.metadata).toMatchObject({ forced: true, originalName: "text-forced.pdf" });
  });
});

describe("DELETE /admin/media/{id} — F-407: the refusal names real usages", () => {
  it("🔴 F-407: a page that names the asset is refused, and the usages list shows it", async () => {
    const { storage } = memoryStorage();
    const asset = await makeAsset("named");
    const entry = await entryNaming(asset.id);
    const error = await refusal(() => deleteMedia(asset.id, storage));
    expect(error?.messageKey).toBe("attachment.asset_still_attached");
    expect(error?.messageParams).toMatchObject({ count: 1 });
    const usages = await getMediaUsages(asset.id);
    expect(usages).toEqual([expect.objectContaining({ ownerType: "entry", ownerId: entry.id })]);
    expect(usages.length).toBe(error?.messageParams?.count);
  });

  it("🔴 F-407: a trashed entry and another organisation's entry do not block the delete", async () => {
    const { storage } = memoryStorage();
    const asset = await makeAsset("elsewhere");
    await entryNaming(asset.id, { deletedAt: new Date() });
    const other = await prisma.organization.create({ data: { key: "other-m", name: "Other" } });
    await entryNaming(asset.id, { organizationId: other.id });
    expect(await getMediaUsages(asset.id)).toEqual([]);
    await deleteMedia(asset.id, storage);
    expect(await prisma.asset.count({ where: { id: asset.id } })).toBe(0);
  });
});

describe("PUT /admin/media/{id}/focal-point and /poster — F-412", () => {
  it("🔴 F-412: setting the focal point busts the page cache and is audited", async () => {
    const { storage } = memoryStorage();
    const asset = await makeAsset("pic", { kind: "IMAGE", mimeType: "image/png" });
    await setFocalPoint(asset.id, { x: 0.2, y: 0.7 }, storage, { actorId: "user_operator" });
    expect(cache.bust).toHaveBeenCalledWith("asset", asset.id);
    const row = await prisma.auditLog.findFirst({
      where: { targetId: asset.id, action: AuditAction.MediaFocalPointSet },
    });
    expect(row?.actorId).toBe("user_operator");
    // Exactly: the file's name is not in it (#331).
    expect(row?.metadata).toEqual({ to: { x: 0.2, y: 0.7 }, from: null });
  });

  it("🔴 F-412: setting the poster is audited", async () => {
    const video = await makeAsset("clip", { kind: "VIDEO", mimeType: "video/mp4" });
    const poster = await makeAsset("still", { kind: "IMAGE", mimeType: "image/png" });
    await setPoster(video.id, poster.id, "org_root", { actorId: "user_operator" });
    const row = await prisma.auditLog.findFirst({
      where: { targetId: video.id, action: AuditAction.MediaPosterSet },
    });
    expect(row?.actorId).toBe("user_operator");
    expect(row?.metadata).toEqual({ to: poster.id, from: null });
  });

  it("🔴 #331: neither entry names a private file, when it is set and when it is cleared", async () => {
    const { storage } = memoryStorage();
    const still = await makeAsset("passport-page", {
      kind: "IMAGE",
      mimeType: "image/png",
      isPrivate: true,
    });
    const video = await makeAsset("interview-of-a-person", {
      kind: "VIDEO",
      mimeType: "video/mp4",
      isPrivate: true,
    });
    const by = { actorId: "user_operator" };
    await setFocalPoint(still.id, { x: 0.2, y: 0.7 }, storage, by);
    await setFocalPoint(still.id, null, storage, by);
    await setPoster(video.id, still.id, "org_root", by);
    await setPoster(video.id, null, "org_root", by);
    const rows = await prisma.auditLog.findMany({
      where: {
        targetId: { in: [still.id, video.id] },
        action: { in: [AuditAction.MediaFocalPointSet, AuditAction.MediaPosterSet] },
      },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(4);
    for (const { originalName } of [still, video]) {
      expect(originalName).toBeTruthy();
      expect(JSON.stringify(rows)).not.toContain(originalName);
    }
  });
});

describe("variant keys — F-413: the cuts are keyed by organisation and policy", () => {
  it("🔴 F-413: the same bytes in two organisations keep separate cut files", async () => {
    const other = await prisma.organization.create({ data: { key: "other-v", name: "Other" } });
    const { storage, objects } = memoryStorage();
    const body = await sharp({
      create: { width: 120, height: 80, channels: 3, background: "#336699" },
    })
      .png()
      .toBuffer();
    const policy = {
      key: "twocuts",
      name: "d",
      maxBytes: 5_000_000,
      allowedKinds: ["IMAGE"],
      allowedMimeTypes: ["image/png"],
      renditionSet: { card: { width: 60, height: 60 } },
    };
    const row = await prisma.uploadPolicy.create({ data: policy as never });
    const { resolvePolicy } = await import("../../src/services/media/upload-policy.js");
    const resolved = resolvePolicy(row);
    const a = await acceptUploadWithPolicy(
      {
        organizationId: "org_root",
        body,
        contentType: "image/png",
        originalName: "same.png",
      },
      resolved,
      storage,
    );
    const b = await acceptUploadWithPolicy(
      {
        organizationId: other.id,
        body,
        contentType: "image/png",
        originalName: "same.png",
      },
      resolved,
      storage,
    );
    const keyA = (a.variants as Record<string, { key: string }>).card!.key;
    const keyB = (b.variants as Record<string, { key: string }>).card!.key;
    expect(keyA).not.toBe(keyB);
    expect(objects.has(keyA) && objects.has(keyB)).toBe(true);
  });
});

// A write to an asset states an event, which its unit has to declare.
await composeFirstParty();

describe("regeneration — F-428: a changed width is not 'already right'", () => {
  it("🔴 F-428: the same names with another width do not match", () => {
    const cut = { key: "k", url: "", width: 200, height: 100, quality: 75 };
    expect(
      variantsMatch({ thumb: cut }, { thumb: { width: 400 } }, { width: 1000, height: 500 }),
    ).toBe(false);
    expect(
      variantsMatch({ thumb: cut }, { thumb: { width: 200 } }, { width: 1000, height: 500 }),
    ).toBe(true);
    // An original smaller than the declaration: the cut is the original's width.
    expect(
      variantsMatch(
        { thumb: { ...cut, width: 150 } },
        { thumb: { width: 400 } },
        { width: 150, height: 75 },
      ),
    ).toBe(true);
  });
});

describe("POST /admin/media/uploads/{id}/confirm — F-429, F-430", () => {
  async function grantIn(status: "CONFIRMED" | "REJECTED", confirmedAt: Date | null) {
    const policy = await prisma.uploadPolicy.create({
      data: {
        key: `p${Math.random().toString(36).slice(2, 8)}`,
        name: "p",
        maxBytes: 1000,
        allowedKinds: ["RAW"],
        allowedMimeTypes: ["application/pdf"],
        renditionSet: {},
      } as never,
    });
    const grant = await prisma.uploadGrant.create({
      data: {
        organizationId: "org_root",
        uploadPolicyId: policy.id,
        storageKey: `uploads/staging/${policy.key}/tok.pdf`,
        declaredMimeType: "application/pdf",
        declaredSizeBytes: 10,
        originalName: "x.pdf",
        status,
        confirmedAt,
        expiresAt: new Date(Date.now() - 48 * 3600 * 1000),
      } as never,
    });
    return { policy, grant };
  }

  it("🔴 F-429: the sweep reclaims a confirmed grant whose file was never made", async () => {
    const { storage, objects, deleted } = memoryStorage();
    const { grant } = await grantIn("CONFIRMED", new Date(Date.now() - 48 * 3600 * 1000));
    objects.set(grant.storageKey, Buffer.from("%PDF"));
    const result = await runUploadGrantSweep(storage);
    expect(result.reclaimedStalled).toBe(1);
    expect(deleted).toContain(grant.storageKey);
    const after = await prisma.uploadGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(after.status).toBe("REJECTED");
  });

  it("F-429: a recent claim is left alone", async () => {
    const { storage, objects, deleted } = memoryStorage();
    const { grant } = await grantIn("CONFIRMED", new Date());
    objects.set(grant.storageKey, Buffer.from("%PDF"));
    const result = await runUploadGrantSweep(storage);
    expect(result.reclaimedStalled).toBe(0);
    expect(deleted).toEqual([]);
  });

  it("🔴 F-430: confirming a refused grant says it was refused, not expired", async () => {
    const { storage } = memoryStorage();
    const { grant } = await grantIn("REJECTED", null);
    const error = await refusal(() =>
      confirmUploadGrant({ organizationId: "org_root" } as never, grant.id, storage),
    );
    expect(error?.messageKey).toBe("upload_grant.content_rejected");
  });
});

describe("DELETE /admin/media/upload-policies/{id} — F-427", () => {
  it("🔴 F-427: a policy that granted an upload is deleted with its grants, not refused with a 500", async () => {
    const policy = await prisma.uploadPolicy.create({
      data: {
        key: "once_used",
        name: "p",
        maxBytes: 1000,
        allowedKinds: ["RAW"],
        allowedMimeTypes: ["application/pdf"],
        renditionSet: {},
      } as never,
    });
    const grant = await prisma.uploadGrant.create({
      data: {
        organizationId: "org_root",
        uploadPolicyId: policy.id,
        storageKey: "uploads/staging/once_used/t.pdf",
        declaredMimeType: "application/pdf",
        declaredSizeBytes: 10,
        originalName: "x.pdf",
        status: "SWEPT",
        expiresAt: new Date(),
      } as never,
    });
    await deleteUploadPolicyDef(policy.id, null);
    expect(await prisma.uploadPolicy.count({ where: { id: policy.id } })).toBe(0);
    expect(await prisma.uploadGrant.count({ where: { id: grant.id } })).toBe(0);
  });
});
