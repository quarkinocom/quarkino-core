import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  acceptUpload,
  uploadFormFile,
  uploadMedia,
} from "../../src/services/media/media.service.js";
import { POLICY_KEY } from "../../src/services/media/policy-defaults.js";
import { AppError } from "../../src/utils/app-error.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * The same file, offered to every upload path (M36 T36.1c AC5).
 *
 * Before this milestone the four paths disagreed, and not subtly: a case
 * document sniffed its bytes and a media-library upload did not, a form file
 * capped at 10 MB and a UGC attachment at whatever the document setting said.
 * The same passport scan was accepted by one and refused by another with no
 * operator having chosen that. The property under test is that a policy — not a
 * path — decides.
 */

/** In-memory storage: the enforcement decision is what matters, not the bucket. */
function memoryStorage(): MediaStorage {
  const objects = new Map<string, Buffer>();
  return {
    put: async ({ body, key }: { body: Buffer; contentType: string; key?: string }) => {
      const storageKey = key ?? `media/${objects.size}-${body.length}.bin`;
      objects.set(storageKey, body);
      return storageKey;
    },
    get: async (key: string) => ({ body: objects.get(key)!, contentType: "application/pdf" }),
    // An upload reusing another rule's object looks it up first (#178).
    headObject: async (key: string) =>
      objects.has(key)
        ? { contentType: "application/pdf", contentLength: objects.get(key)!.length }
        : null,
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
/** A PNG's real signature, mislabelled as a PDF — the file every path must refuse. */
const PNG_CALLING_ITSELF_PDF = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d]),
  Buffer.from("IHDR"),
  Buffer.alloc(13),
]);

async function outcome(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return "accepted";
  } catch (error) {
    return error instanceof AppError ? `refused:${error.messageKey}` : `threw:${String(error)}`;
  }
}

/**
 * 🔒 #739 — the same bytes, two policies, and which one governs the answer.
 *
 * `storeAccepted` deduped by checksum BEFORE any policy was applied, so the
 * second upload of identical bytes was handed the first upload's asset —
 * carrying the first upload's `isPrivate`. That column is what `streamAsset`
 * reads to decide whether anybody holding the id receives the object, so this
 * was not a column with the wrong value in it: it was THE column, read where
 * it decides who gets the bytes.
 *
 * The two directions are not symmetrical, which is why both are here. Public
 * first, then private, hands the private caller a public asset the media route
 * will serve to anyone — a disclosure. Private first, then public, hands the
 * public caller a private asset and their page renders nothing — a bug, and a
 * loud one. A test of only the second direction would have been green about
 * the harmless half.
 */
describe("#739 — one object, one asset per policy", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  async function privatePolicy() {
    const base = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    return prisma.uploadPolicy.create({
      data: {
        key: "m39_private",
        name: "Private",
        minBytes: base.minBytes,
        maxBytes: base.maxBytes,
        allowedMimeTypes: base.allowedMimeTypes,
        allowedExtensions: base.allowedExtensions,
        allowedKinds: base.allowedKinds,
        isPrivate: true,
      },
    });
  }

  it("public first, then private — the disclosure direction", async () => {
    const storage = memoryStorage();
    await privatePolicy();
    const file = {
      organizationId: ROOT_ORGANIZATION_ID,
      body: PDF,
      contentType: "application/pdf",
      originalName: "form.pdf",
    };

    const pub = await acceptUpload({ ...file, policyKey: POLICY_KEY.Default }, storage);
    const priv = await acceptUpload({ ...file, policyKey: "m39_private" }, storage);

    expect(priv.id, "the private upload was handed the public asset").not.toBe(pub.id);
    expect(priv.isPrivate, "and it would have been served to anybody with the id").toBe(true);
    // One object underneath, which is the whole reason the dedupe existed.
    expect(priv.storageKey).toBe(pub.storageKey);
  });

  it("private first, then public — the direction that merely 404s", async () => {
    const storage = memoryStorage();
    await privatePolicy();
    const file = {
      organizationId: ROOT_ORGANIZATION_ID,
      body: PDF,
      contentType: "application/pdf",
      originalName: "form.pdf",
    };

    const priv = await acceptUpload({ ...file, policyKey: "m39_private" }, storage);
    const pub = await acceptUpload({ ...file, policyKey: POLICY_KEY.Default }, storage);

    expect(pub.id).not.toBe(priv.id);
    expect(pub.isPrivate).toBe(false);
    expect(pub.storageKey).toBe(priv.storageKey);
  });

  it("and the same policy twice is still ONE asset — the dedupe still dedupes", async () => {
    const storage = memoryStorage();
    const file = {
      organizationId: ROOT_ORGANIZATION_ID,
      body: PDF,
      contentType: "application/pdf",
      originalName: "form.pdf",
    };

    const first = await acceptUpload({ ...file, policyKey: POLICY_KEY.Default }, storage);
    const second = await acceptUpload({ ...file, policyKey: POLICY_KEY.Default }, storage);

    expect(second.id).toBe(first.id);
    expect(await prisma.asset.count()).toBe(1);
  });
});

describe("every upload path answers to the same policy (T36.1c)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("AC5: refuses a mislabelled file identically on every path", async () => {
    const storage = memoryStorage();
    const file = {
      organizationId: ROOT_ORGANIZATION_ID,
      body: PNG_CALLING_ITSELF_PDF,
      contentType: "application/pdf",
      originalName: "passport.pdf",
    };

    const results = await Promise.all([
      outcome(() => uploadMedia(file, storage)),
      outcome(() => uploadFormFile(file, storage)),
      outcome(() => acceptUpload({ ...file, policyKey: POLICY_KEY.UgcAttachment }, storage)),
    ]);

    // One answer, not three. Before M36 the media library accepted this.
    expect(new Set(results).size).toBe(1);
    expect(results[0]).toBe("refused:upload.content_mismatch");
  });

  it("AC5: accepts a genuine PDF on the paths whose policy allows documents", async () => {
    const storage = memoryStorage();
    const file = { body: PDF, contentType: "application/pdf", originalName: "guide.pdf" };

    for (const policyKey of [POLICY_KEY.Default, POLICY_KEY.FormFile, POLICY_KEY.UgcAttachment]) {
      // A fresh checksum per path, so the dedupe does not answer for the second.
      const unique = Buffer.concat([file.body, Buffer.from(policyKey)]);
      expect(
        await outcome(() =>
          acceptUpload(
            { organizationId: ROOT_ORGANIZATION_ID, ...file, body: unique, policyKey },
            storage,
          ),
        ),
      ).toBe("accepted");
    }
  });

  it("AC7: records the policy the asset was accepted under", async () => {
    const storage = memoryStorage();
    const asset = await acceptUpload(
      {
        organizationId: ROOT_ORGANIZATION_ID,
        body: PDF,
        contentType: "application/pdf",
        originalName: "guide.pdf",
        policyKey: POLICY_KEY.UgcAttachment,
      },
      storage,
    );

    const policy = await prisma.uploadPolicy.findUniqueOrThrow({
      where: { key: POLICY_KEY.UgcAttachment },
    });
    expect(asset.uploadPolicyId).toBe(policy.id);
    // …and the private flag comes from the policy rather than a literal at the
    // call site, which is what makes it visible to an operator.
    expect(asset.isPrivate).toBe(true);
  });

  it("AC4: a limit named by the caller is not consulted", async () => {
    const storage = memoryStorage();
    await prisma.uploadPolicy.update({
      where: { key: POLICY_KEY.Default },
      data: { maxBytes: 8, kindMaxBytes: {} },
    });

    const outcomeWithClaim = await outcome(() =>
      uploadMedia(
        {
          organizationId: ROOT_ORGANIZATION_ID,
          body: PDF,
          contentType: "application/pdf",
          originalName: "big.pdf",
          // A caller inventing a bigger allowance. It is not overridden — the
          // enforcer never looks at the request for a constraint.
          ...({ maxBytes: 10_000_000 } as Record<string, unknown>),
        },
        storage,
      ),
    );
    // `_bytes`, because an 8-byte ceiling is named in bytes since #1026 — the
    // unit the sentence uses is chosen from the value, so the number is exact
    // at every size. This one used to render "0 MB".
    expect(outcomeWithClaim).toBe("refused:upload.too_large_bytes");
  });

  it("a policy's kind list refuses a file the other policies accept", async () => {
    const storage = memoryStorage();
    // `ugc_attachment` accepts RAW only; an image is refused there and accepted
    // by the media library, because an operator said so — not because the paths
    // were written by different people.
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from([0x00, 0x00, 0x00, 0x0d]),
      Buffer.from("IHDR"),
      Buffer.alloc(13),
    ]);
    const file = {
      organizationId: ROOT_ORGANIZATION_ID,
      body: png,
      contentType: "image/png",
      originalName: "a.png",
    };

    expect(
      await outcome(() => acceptUpload({ ...file, policyKey: POLICY_KEY.UgcAttachment }, storage)),
    ).toBe("refused:upload.type_not_allowed");
  });
});
