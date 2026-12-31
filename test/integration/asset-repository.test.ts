import { composeFirstParty } from "../helpers/composition.js";
import { beforeEach, describe, expect, it } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  createAsset,
  deleteAsset,
  findAssetForPolicy,
  findAssetById,
  listAssets,
} from "../../src/repositories/media/asset.repository.js";

// T3.1 — Asset repository against a real Postgres.
//
// Scenarios:
//  A1  createAsset persists the record (with defaulted empty variants) and findById reads it back.
//  A2  findAssetForPolicy returns the existing asset for these bytes UNDER THIS
//      policy (the dedupe lookup, bounded by #739) or null.
//  A3  storageKey is NOT unique since #739 — one stored object backs one asset
//      per upload policy — and `[checksum, uploadPolicyId]` is what is rejected
//      twice over.
//  A4  listAssets pages newest-first and filters by kind, returning a total.
//  A5  deleteAsset removes the row.

// A write to an asset states an event, which its unit has to declare.
await composeFirstParty();

function imageInput(overrides: Partial<Parameters<typeof createAsset>[0]> = {}) {
  return {
    organizationId: ROOT_ORGANIZATION_ID,
    kind: "IMAGE" as const,
    storageKey: "media/hash-image.png",
    mimeType: "image/png",
    sizeBytes: 1234,
    originalName: "photo.png",
    checksum: "hash-image",
    width: 800,
    height: 600,
    ...overrides,
  };
}

describe("asset repository (T3.1)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("A1 creates and reads back an asset with defaulted variants", async () => {
    const created = await createAsset(imageInput());
    expect(created.id).toBeTruthy();
    expect(created.variants).toEqual({});
    expect(created.durationSec).toBeNull();

    const found = await findAssetById(created.id);
    expect(found).not.toBeNull();
    expect(found?.storageKey).toBe("media/hash-image.png");
    expect(found?.width).toBe(800);
  });

  it("A2 finds an asset by checksum, or null when absent", async () => {
    await createAsset(imageInput({ checksum: "abc", storageKey: "media/abc.png" }));
    expect(await findAssetForPolicy("abc", null, ROOT_ORGANIZATION_ID, "")).not.toBeNull();
    expect(await findAssetForPolicy("nope", null, ROOT_ORGANIZATION_ID, "")).toBeNull();
  });

  it("A2b reads per INTENT too, because the intent is part of the key (#910)", async () => {
    // The fourth member, and the read has to see exactly what the unique index
    // sees: wider and it hands a caller a row uploaded for something else,
    // narrower and every second upload throws instead of de-duplicating. The
    // empty intent is a value here, not an absence — it is what every upload
    // that declares none carries.
    await createAsset(
      imageInput({
        checksum: "same",
        storageKey: "media/same.png",
        uploadIntent: "form_field:f:cv",
      }),
    );
    expect(
      await findAssetForPolicy("same", null, ROOT_ORGANIZATION_ID, "form_field:f:cv"),
    ).not.toBeNull();
    expect(await findAssetForPolicy("same", null, ROOT_ORGANIZATION_ID, "")).toBeNull();
    expect(
      await findAssetForPolicy("same", null, ROOT_ORGANIZATION_ID, "form_field:f:passport"),
    ).toBeNull();

    // And the index agrees: the same bytes under the same policy for a
    // different intent is a second ROW, not a collision.
    const second = await createAsset(
      imageInput({
        checksum: "same",
        storageKey: "media/same.png",
        uploadIntent: "form_field:f:passport",
      }),
    );
    expect(second.id).toBeTruthy();
  });

  it("A3 allows a second asset over the SAME object, under a different policy", async () => {
    // #739 — the privacy fix. The same bytes accepted under a public and a
    // private policy are two rows over one stored object, each carrying its
    // own `isPrivate`. While `storageKey` was unique this was impossible, so
    // the dedupe had to hand the second caller the first caller's asset.
    const first = await createAsset(imageInput({ uploadPolicyId: null }));
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    const second = await createAsset(imageInput({ uploadPolicyId: policy.id }));

    expect(second.id).not.toBe(first.id);
    expect(second.storageKey).toBe(first.storageKey);
  });

  it("A3 rejects a second asset with the same bytes AND the same policy", async () => {
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    await createAsset(imageInput({ uploadPolicyId: policy.id }));
    await expect(
      createAsset(imageInput({ uploadPolicyId: policy.id, storageKey: "media/elsewhere.png" })),
    ).rejects.toThrow();
  });

  it("A4 lists newest-first, filters by kind, and returns a total", async () => {
    await createAsset(imageInput({ storageKey: "media/a.png", checksum: "a" }));
    await createAsset(
      imageInput({
        kind: "VIDEO",
        storageKey: "media/b.mp4",
        checksum: "b",
        mimeType: "video/mp4",
        durationSec: 12,
      }),
    );

    const [all, total] = await listAssets({ organizationId: ROOT_ORGANIZATION_ID });
    expect(total).toBe(2);
    expect(all).toHaveLength(2);
    // newest-first
    expect(all[0]?.storageKey).toBe("media/b.mp4");

    const [videos, videoTotal] = await listAssets({
      kind: "VIDEO",
      organizationId: ROOT_ORGANIZATION_ID,
    });
    expect(videoTotal).toBe(1);
    expect(videos[0]?.durationSec).toBe(12);
  });

  it("A5 deletes an asset", async () => {
    const created = await createAsset(imageInput());
    await deleteAsset(created.id);
    expect(await findAssetById(created.id)).toBeNull();
    expect(await prisma.asset.count()).toBe(0);
  });
});
