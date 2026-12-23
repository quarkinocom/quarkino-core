import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { acceptUpload } from "../../src/services/media/media.service.js";
import { POLICY_KEY } from "../../src/services/media/policy-defaults.js";
import { findAssetForPolicy } from "../../src/repositories/media/asset.repository.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

/**
 * An asset belongs to one organisation, and de-duplication does not cross that
 * line (#755, the remainder of #707).
 *
 * ## The bug this exists to keep out is one #739 would have introduced
 *
 * #739 made the row key `(checksum, uploadPolicyId)` so a private upload could
 * not resolve to a public object. That key is correct only while every asset is
 * in one organisation — which was true, and only because the create path pinned
 * the column to root. Take the pin away and two tenants uploading the same bytes
 * under the same policy collide on it, and `createAssetDeduped`'s P2002 recovery
 * hands the second uploader the FIRST organisation's row: its id, its privacy
 * flag, its creator. Widening the key and narrowing `findAssetForPolicy` are one
 * change, and this file is what says so.
 *
 * ## Why the object is deliberately NOT separated
 *
 * The bytes stay shared. `findStoredObjectByChecksum` is declared unscoped and
 * paired with `countOtherAssetsWithChecksum` (the reuse read and the delete
 * check must see the same set), so each organisation gets its own ROW pointing
 * at ONE object. The row count grows with tenants; the bucket does not. A test
 * that asserted two different storage keys would be asserting a regression.
 */

/** In-memory storage, so the assertion is about rows and keys rather than a bucket. */
function memoryStorage(): MediaStorage {
  const objects = new Map<string, Buffer>();
  return {
    put: async ({ body, key }: { body: Buffer; contentType: string; key?: string }) => {
      const storageKey = key ?? `media/${objects.size}-${body.length}.bin`;
      objects.set(storageKey, body);
      return storageKey;
    },
    get: async (key: string) => ({ body: objects.get(key)!, contentType: "application/pdf" }),
    // An upload reusing another row's object looks it up first (#178).
    headObject: async (key: string) =>
      objects.has(key) ? { contentLength: objects.get(key)!.length } : null,
    delete: async (key: string) => {
      objects.delete(key);
    },
    publicUrl: (key: string) => `/media/${key}`,
  } as unknown as MediaStorage;
}

const PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n"),
  Buffer.alloc(64, 0x20),
  Buffer.from("%%EOF"),
]);

describe("an asset belongs to one organisation (#755)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  const uid = () => Math.random().toString(36).slice(2, 10);
  const otherOrg = () => prisma.organization.create({ data: { key: `o-${uid()}`, name: "O" } });

  it("two organisations uploading the same bytes get their OWN row, over ONE object", async () => {
    const storage = memoryStorage();
    const a = await otherOrg();
    const b = await otherOrg();
    const file = { body: PDF, contentType: "application/pdf", originalName: "contract.pdf" };

    const first = await acceptUpload(
      { ...file, organizationId: a.id, policyKey: POLICY_KEY.FormFile },
      storage,
    );
    const second = await acceptUpload(
      { ...file, organizationId: b.id, policyKey: POLICY_KEY.FormFile },
      storage,
    );

    // The row is theirs. Before the key was widened, `second` WAS `first`.
    expect(second.id, "the second tenant was handed the first tenant's asset").not.toBe(first.id);
    expect(first.organizationId).toBe(a.id);
    expect(second.organizationId).toBe(b.id);

    // And the object is shared, which is the half that must not regress.
    expect(second.storageKey, "the bytes were stored twice").toBe(first.storageKey);
  });

  it("the same organisation uploading twice still gets ONE row", async () => {
    // The narrowing must not cost the de-duplication it was built around: the
    // #739 behaviour is unchanged WITHIN a tenant, which is where it applies.
    const storage = memoryStorage();
    const org = await otherOrg();
    const file = {
      body: PDF,
      contentType: "application/pdf",
      originalName: "contract.pdf",
      organizationId: org.id,
    };

    const first = await acceptUpload({ ...file, policyKey: POLICY_KEY.FormFile }, storage);
    const second = await acceptUpload({ ...file, policyKey: POLICY_KEY.FormFile }, storage);

    expect(second.id).toBe(first.id);
  });

  it("the pre-check answers per organisation, so it agrees with the key", async () => {
    // `findAssetForPolicy` is the read that decides whether to store at all. If
    // it saw wider than the unique index, it would return a row the caller may
    // not have; narrower, and every second upload would throw instead of
    // de-duplicating. The two must be the same shape.
    const storage = memoryStorage();
    const a = await otherOrg();
    const b = await otherOrg();
    const asset = await acceptUpload(
      {
        body: PDF,
        contentType: "application/pdf",
        originalName: "contract.pdf",
        organizationId: a.id,
        policyKey: POLICY_KEY.FormFile,
      },
      storage,
    );

    expect(await findAssetForPolicy(asset.checksum, asset.uploadPolicyId, a.id, "")).not.toBeNull();
    expect(await findAssetForPolicy(asset.checksum, asset.uploadPolicyId, b.id, "")).toBeNull();
    expect(
      await findAssetForPolicy(asset.checksum, asset.uploadPolicyId, ROOT_ORGANIZATION_ID, ""),
    ).toBeNull();
    // The intent is the fourth member of that key since #910, and the read has
    // to narrow by it for the same reason it narrows by the organisation.
    expect(
      await findAssetForPolicy(asset.checksum, asset.uploadPolicyId, a.id, "form_field:f:cv"),
    ).toBeNull();
  });
});
